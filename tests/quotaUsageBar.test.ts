import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  buildUsageBar,
  usageLevel,
  type UsageRange,
} from '@/features/quota/accounts/usageBarModel';
import type { CompanionHistoryCycle } from '@/services/api/quotaCompanion';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';

const originalTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/New_York';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const iso = (ms: number) => new Date(ms).toISOString();
const at = (month: number, day: number, hour = 0) => new Date(2026, month - 1, day, hour).getTime();

const cycle = (
  window: string,
  start: number,
  end: number,
  points: [number, number][]
): CompanionHistoryCycle => ({
  window,
  start: iso(start),
  end: iso(end),
  peak_percent: Math.max(0, ...points.map(([, percent]) => percent)),
  points: points.map(([time, percent]) => [iso(time), percent]),
});

const bar = (cycles: CompanionHistoryCycle[], range: UsageRange, nowMs: number) =>
  buildUsageBar({ cycles, range, nowMs, provider: 'claude' });

describe('daily weekly spend', () => {
  test.each([
    ['spring forward', 3, 8, 23],
    ['fall back', 11, 1, 25],
  ])('%s day is one %d/%d segment', (_name, month, day, hours) => {
    const start = at(month, day - 1);
    const data = bar(
      [
        cycle('seven_day', start, start + 7 * DAY_MS, [
          [at(month, day, 1), 10],
          [at(month, day, 23), 30],
        ]),
      ],
      '7d',
      at(month, day + 1, 12)
    );
    const dst = data.segments.find((segment) => segment.startMs === at(month, day))!;
    expect((dst.endMs - dst.startMs) / HOUR_MS).toBe(hours);
    expect(dst.percent).toBe(30);
  });

  test('a reset at midnight restarts the peak on the new day', () => {
    const midnight = at(6, 10);
    const data = bar(
      [
        cycle('seven_day', midnight - 7 * DAY_MS, midnight, [[midnight - HOUR_MS, 90]]),
        cycle('seven_day', midnight, midnight + 7 * DAY_MS, [[midnight, 5]]),
      ],
      '7d',
      at(6, 10, 12)
    );
    expect(data.segments.at(-2)!.percent).toBe(90);
    expect(data.segments.at(-1)!.percent).toBe(5);
    expect(data.segments.at(-1)!.running).toBe(true);
  });

  test('a flickering reading counts once', () => {
    const data = bar(
      [
        cycle('seven_day', at(6, 10), at(6, 17), [
          [at(6, 10, 1), 2],
          [at(6, 10, 2), 1],
          [at(6, 10, 3), 2],
        ]),
      ],
      '7d',
      at(6, 10, 12)
    );
    expect(data.segments.at(-1)!.percent).toBe(2);
  });

  test('never derives daily spend from 5h cycles', () => {
    const cycles = [cycle('five_hour', at(6, 10, 1), at(6, 10, 6), [[at(6, 10, 2), 80]])];
    expect(bar(cycles, '14d', at(6, 10, 12)).segments).toEqual([]);
  });

  test('a window across the range edge only counts increases inside the range', () => {
    const data = bar(
      [
        cycle('seven_day', at(6, 1), at(6, 8), [
          [at(6, 2), 40],
          [at(6, 5, 12), 55],
        ]),
      ],
      '7d',
      at(6, 11, 12)
    );
    // Range starts Jun 5; the 40% spent before it is not attributed to any day.
    expect(data.segments.map((segment) => segment.percent)).toEqual([15, 0, 0]);
    expect(data.segments[0].left).toBe(0);
  });

  test('takes the most spent scoped weekly instead of adding them', () => {
    const data = bar(
      [
        cycle('gemini-weekly', at(6, 10), at(6, 17), [[at(6, 10, 1), 20]]),
        cycle('3p-weekly', at(6, 10), at(6, 17), [[at(6, 10, 1), 35]]),
      ],
      '7d',
      at(6, 10, 12)
    );
    expect(data.segments.at(-1)!.percent).toBe(35);
  });
});

describe('5h segments', () => {
  const now = at(6, 10, 12);

  test('places real cycles, clips the range edge and marks the running one', () => {
    const data = buildUsageBar({
      cycles: [
        cycle('five_hour', now - 27 * HOUR_MS, now - 22 * HOUR_MS, [[now - 23 * HOUR_MS, 40]]),
        cycle('five_hour', now - 2 * HOUR_MS, now + 3 * HOUR_MS, [[now - HOUR_MS, 96]]),
        cycle('five_hour', now - 40 * HOUR_MS, now - 35 * HOUR_MS, [[now - 39 * HOUR_MS, 10]]),
      ],
      range: '1d',
      nowMs: now,
      provider: 'claude',
      values: [
        {
          provider: 'claude',
          window: 'five_hour',
          usd_per_point: 0.5,
          sample_points: 1,
          from: '',
          to: '',
        },
      ],
    });
    const [edge, running] = data.segments;
    expect(data.segments).toHaveLength(2);
    expect(edge).toMatchObject({ left: 0, percent: 40, level: 'low', usd: 20, running: false });
    expect(edge.width).toBeCloseTo(2 / 24);
    expect(running).toMatchObject({ percent: 96, level: 'critical', running: true });
    expect(running.left + running.width).toBeCloseTo(1);
  });

  test('empty data yields no segments', () => {
    for (const range of ['1d', '7d', '14d'] as const)
      expect(bar([], range, now).segments).toEqual([]);
  });

  test('colour thresholds', () => {
    expect([49.9, 50, 79, 80, 94, 95].map(usageLevel)).toEqual([
      'low',
      'medium',
      'medium',
      'high',
      'high',
      'critical',
    ]);
  });
});
