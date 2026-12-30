import { describe, expect, test } from 'bun:test';
import { aggregate, DAY, HOUR, project } from '../src/features/quota/pool/model';
import {
  averageMultiplier,
  multiplierAt,
  parsePromotions,
  type Promotion,
} from '../src/features/quota/pool/promotions';

const NOW = 1_793_000_000_000;
const promo = (multiplier: number, from: number, to: number): Promotion => ({
  provider: 'claude',
  multiplier,
  start: NOW + from * HOUR,
  end: NOW + to * HOUR,
  label: `${multiplier}x`,
});
const pool = (remaining: number) =>
  aggregate(
    [
      {
        id: 'a',
        provider: 'claude',
        capacity: 100,
        windows: [{ id: 'weekly', remaining, resetAt: NOW + 5 * DAY }],
      },
    ],
    NOW
  )[0];

describe('capacity promotions', () => {
  test('steps down when a promotion ends during the projection', () => {
    // 50 points doubled is 100; 10/h leaves 50 (25 unpromoted) at 5h, empty at 7.5h.
    const result = project(pool(50), NOW, NOW + 10 * HOUR, 10, [promo(2, -1, 5)]);
    expect(result.points[0]).toMatchObject({ value: 100, multiplier: 2 });
    expect(result.points.filter((p) => p.at === NOW + 5 * HOUR)).toMatchObject([
      { kind: 'drain', value: 50 },
      { kind: 'promotion', value: 25 },
    ]);
    expect(result.emptyAt).toBe(NOW + 7.5 * HOUR);
  });

  test('steps up when a promotion starts', () => {
    const result = project(pool(50), NOW, NOW + 4 * HOUR, 10, [promo(2, 2, 100)]);
    expect(result.points.find((p) => p.kind === 'promotion')).toMatchObject({
      at: NOW + 2 * HOUR,
      value: 60,
    });
    expect(result.points.at(-1)?.value).toBe(40);
  });

  test('multiplies overlapping promotions', () => {
    const both = [promo(2, -1, 2), promo(1.5, -1, 4)];
    expect(multiplierAt(both, 'claude', NOW)).toBe(3);
    expect(multiplierAt(both, 'codex', NOW)).toBe(1);
    // 40 × 3 = 120; 30/h leaves 60 at 2h (20 unpromoted), then 30 at 1.5×.
    const result = project(pool(40), NOW, NOW + 3 * HOUR, 30, both);
    expect(result.points[0].value).toBe(120);
    expect(result.points.filter((p) => p.at === NOW + 2 * HOUR).map((p) => p.value)).toEqual([
      60, 30,
    ]);
    expect(result.emptyAt).toBe(NOW + 3 * HOUR);
  });

  test('averages past multipliers by time', () => {
    // 1h at 1, 1h at 2, 1h at 3, 1h at 1.5.
    expect(
      averageMultiplier([promo(2, 1, 3), promo(1.5, 2, 4)], 'claude', NOW, NOW + 4 * HOUR)
    ).toBeCloseTo(1.875);
  });

  test('ignores unusable entries', () => {
    const entry = (multiplier: number, start: string, end: string) => ({
      provider: 'Claude',
      multiplier,
      start,
      end,
      label: 'x',
    });
    const parsed = parsePromotions([
      entry(2, '2030-01-01T00:00:00Z', '2030-01-02T00:00:00Z'),
      entry(0, '2030-01-01T00:00:00Z', '2030-01-02T00:00:00Z'),
      entry(2, '2030-01-02T00:00:00Z', '2030-01-01T00:00:00Z'),
      entry(2, 'never', '2030-01-02T00:00:00Z'),
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].provider).toBe('claude');
  });
});
