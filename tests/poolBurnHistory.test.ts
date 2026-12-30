import { describe, expect, test } from 'bun:test';
import { poolBurnFromHistory } from '../src/features/quota/pool/burnHistory';
import { aggregate, HOUR } from '../src/features/quota/pool/model';
import type { CompanionHistoryCycle } from '../src/services/api/quotaCompanion';

const NOW = 1_793_000_000_000;
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();
const cycle = (
  points: [number, number][],
  window = 'secondary',
  lengthHours = 168
): CompanionHistoryCycle => ({
  window,
  start: iso(points[0][0]),
  end: iso(points[0][0] + lengthHours),
  peak_percent: Math.max(...points.map(([, used]) => used)),
  points: points.map(([hours, used]) => [iso(hours), used]),
});
const pool = (...capacities: number[]) =>
  aggregate(
    capacities.map((capacity, i) => ({
      id: `${i}`,
      provider: 'codex',
      capacity,
      windows: [{ id: 'weekly', remaining: capacity, resetAt: null }],
    })),
    NOW
  )[0];
const week = [
  cycle([
    [-24, 40],
    [-20, 50],
    [-18, 45],
    [-16, 52],
    [-10, 60],
  ]),
  cycle([
    [-9, 2],
    [0, 8],
  ]),
];

describe('burn from plugin history', () => {
  test('counts rises past the running peak and nothing across a reset', () => {
    // 10 + 2 + 8 before the reset, 6 after it.
    expect(poolBurnFromHistory(pool(100), { '0': week }, NOW, 24)).toBeCloseTo(26 / 24);
  });

  test('weights by plan size and sums accounts', () => {
    expect(poolBurnFromHistory(pool(100, 250), { '0': week, '1': week }, NOW, 24)).toBeCloseTo(
      (26 * 3.5) / 24
    );
  });

  test('takes only the share of a rise that falls inside the period', () => {
    const cycles = [
      cycle([
        [-36, 10],
        [-12, 34],
        [0, 34],
      ]),
    ];
    expect(poolBurnFromHistory(pool(100), { '0': cycles }, NOW, 24)).toBeCloseTo(0.5);
  });

  test('ignores five-hour windows', () => {
    const short = cycle(
      [
        [-4, 0],
        [0, 90],
      ],
      'primary',
      5
    );
    expect(poolBurnFromHistory(pool(100), { '0': [...week, short] }, NOW, 24)).toBeCloseTo(26 / 24);
    expect(poolBurnFromHistory(pool(100), { '0': [short] }, NOW, 24)).toBeNull();
  });

  test('applies the multiplier in force at each rise', () => {
    expect(
      poolBurnFromHistory(pool(100), { '0': week }, NOW, 24, (at) =>
        at > NOW - 9.5 * HOUR ? 2 : 1
      )
    ).toBeCloseTo(32 / 24);
  });

  test('is null with too little, stale or missing data', () => {
    const recent = [
      cycle([
        [-2, 1],
        [0, 3],
      ]),
    ];
    const stale = [
      cycle([
        [-24, 1],
        [-20, 3],
      ]),
    ];
    expect(poolBurnFromHistory(pool(100), { '0': recent }, NOW, 24)).toBeNull();
    expect(poolBurnFromHistory(pool(100), { '0': stale }, NOW, 24)).toBeNull();
    expect(poolBurnFromHistory(pool(100), { '0': week }, NOW, 72)).toBeNull();
    expect(poolBurnFromHistory(pool(100, 100), { '0': week }, NOW, 24)).toBeNull();
    expect(poolBurnFromHistory(pool(100), {}, NOW, 24)).toBeNull();
  });
});
