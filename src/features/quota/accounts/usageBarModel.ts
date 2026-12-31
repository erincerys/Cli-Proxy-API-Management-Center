/**
 * Geometry and values for the per-account usage bar. React-free.
 */

import type { CompanionHistoryCycle, CompanionValueEntry } from '@/services/api/quotaCompanion';
import { HOUR_MS } from '@/utils/time/durations';

export const USAGE_RANGES = ['1d', '7d', '14d'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const USAGE_RANGE_STORAGE_KEY = 'quotaPage.usageRange';

export type UsageLevel = 'low' | 'medium' | 'high' | 'critical';

export interface UsageSegment {
  key: string;
  startMs: number;
  endMs: number;
  /** Position and size as fractions of the whole range. */
  left: number;
  width: number;
  /** 5h peak (1d) or weekly quota spent that day (7d, 14d). */
  percent: number;
  level: UsageLevel;
  usd: number | null;
  running: boolean;
}

export interface UsageBarData {
  startMs: number;
  endMs: number;
  segments: UsageSegment[];
}

export interface UsageBarInput {
  /** History of ONE account. */
  cycles: readonly CompanionHistoryCycle[];
  range: UsageRange;
  nowMs: number;
  provider: string;
  values?: readonly CompanionValueEntry[];
}

export const usageLevel = (percent: number): UsageLevel =>
  percent >= 95 ? 'critical' : percent >= 80 ? 'high' : percent >= 50 ? 'medium' : 'low';

export function readUsageRange(): UsageRange {
  try {
    const stored = globalThis.localStorage?.getItem(USAGE_RANGE_STORAGE_KEY);
    return USAGE_RANGES.find((range) => range === stored) ?? '1d';
  } catch {
    return '1d';
  }
}

export function writeUsageRange(range: UsageRange): void {
  try {
    globalThis.localStorage?.setItem(USAGE_RANGE_STORAGE_KEY, range);
  } catch {
    // The choice just does not survive a reload.
  }
}

type WindowKind = 'session' | 'weekly';

const KINDS: Record<WindowKind, { accountWide: readonly string[]; any: RegExp }> = {
  session: {
    accountWide: ['five_hour', 'five-hour', 'primary', '5h'],
    any: /(^|[-_])5h($|[-_])|five.?hour|session/i,
  },
  weekly: {
    accountWide: ['seven_day', 'seven-day', 'weekly', 'secondary'],
    any: /week|seven.?day|(^|[-_])7d($|[-_])/i,
  },
};

/** Account-wide windows when the account has them; otherwise every scoped one. */
function cyclesOfKind(cycles: readonly CompanionHistoryCycle[], kind: WindowKind) {
  const { accountWide, any } = KINDS[kind];
  const exact = cycles.filter((cycle) => accountWide.includes(cycle.window));
  return exact.length ? exact : cycles.filter((cycle) => any.test(cycle.window));
}

function dollars(
  percent: number,
  window: string,
  { provider, values }: UsageBarInput
): number | null {
  const rate = values?.find(
    (value) => value.provider === provider && value.window === window
  )?.usd_per_point;
  return typeof rate === 'number' && Number.isFinite(rate) ? percent * rate : null;
}

function cycleSpan(cycle: CompanionHistoryCycle, fallbackMs: number) {
  const start = Date.parse(cycle.start);
  const end = Date.parse(cycle.end);
  return { start, end: Number.isFinite(end) ? end : start + fallbackMs };
}

function sessionBar(input: UsageBarInput): UsageBarData {
  const { nowMs } = input;
  const startMs = nowMs - 24 * HOUR_MS;
  const span = nowMs - startMs;
  const segments = cyclesOfKind(input.cycles, 'session').flatMap((cycle): UsageSegment[] => {
    const { start, end } = cycleSpan(cycle, 5 * HOUR_MS);
    if (!Number.isFinite(start) || end <= startMs || start >= nowMs) return [];
    const from = Math.max(start, startMs);
    return [
      {
        key: `${cycle.window}:${cycle.start}`,
        startMs: start,
        endMs: end,
        left: (from - startMs) / span,
        width: (Math.min(end, nowMs) - from) / span,
        percent: cycle.peak_percent,
        level: usageLevel(cycle.peak_percent),
        usd: dollars(cycle.peak_percent, cycle.window, input),
        running: end > nowMs,
      },
    ];
  });
  // Later entries paint on top, so overlapping scopes show the higher peak.
  segments.sort((a, b) => a.percent - b.percent || a.startMs - b.startMs);
  return { startMs, endMs: nowMs, segments };
}

/** Local midnights; calendar arithmetic keeps 23h and 25h days whole. */
function dayBounds(nowMs: number, days: number): number[] {
  const today = new Date(nowMs);
  return Array.from({ length: days + 1 }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1 + index).getTime()
  );
}

/**
 * Weekly quota spent in each day: increases past the running peak, so a reading
 * that dips and recovers counts once. Each cycle is one weekly period, so the
 * peak restarts at every reset.
 */
function dailySpend(cycles: readonly CompanionHistoryCycle[], bounds: number[], nowMs: number) {
  const spent: (number | null)[] = bounds.slice(1).map(() => null);
  const add = (day: number, amount: number) => {
    spent[day] = (spent[day] ?? 0) + amount;
  };
  for (const cycle of cycles) {
    const { start, end } = cycleSpan(cycle, 7 * 24 * HOUR_MS);
    if (!Number.isFinite(start)) continue;
    for (let day = 0; day < spent.length; day += 1) {
      if (start < bounds[day + 1] && Math.min(end, nowMs) > bounds[day]) add(day, 0);
    }
    const points = cycle.points
      .map(([at, percent]) => ({ at: Date.parse(at), percent }))
      .filter((point) => Number.isFinite(point.at) && Number.isFinite(point.percent))
      .sort((a, b) => a.at - b.at);
    let peak = 0;
    for (const { at, percent } of points) {
      if (percent <= peak) continue;
      const day = bounds.findIndex(
        (bound, i) => i < spent.length && at >= bound && at < bounds[i + 1]
      );
      if (day >= 0) add(day, percent - peak);
      peak = percent;
    }
  }
  return spent;
}

function dailyBar(input: UsageBarInput, days: number): UsageBarData {
  const bounds = dayBounds(input.nowMs, days);
  const startMs = bounds[0];
  const endMs = bounds[days];
  // Different scopes are separate quotas: never add them, show the most spent.
  const byWindow = new Map<string, CompanionHistoryCycle[]>();
  for (const cycle of cyclesOfKind(input.cycles, 'weekly')) {
    byWindow.set(cycle.window, [...(byWindow.get(cycle.window) ?? []), cycle]);
  }
  const series = [...byWindow].map(([window, cycles]) => ({
    window,
    spent: dailySpend(cycles, bounds, input.nowMs),
  }));

  const segments: UsageSegment[] = [];
  for (let day = 0; day < days; day += 1) {
    let top: { window: string; percent: number } | null = null;
    for (const { window, spent } of series) {
      const percent = spent[day];
      if (percent !== null && (!top || percent > top.percent)) top = { window, percent };
    }
    if (!top) continue;
    const percent = Math.round(top.percent * 10) / 10;
    segments.push({
      key: String(bounds[day]),
      startMs: bounds[day],
      endMs: bounds[day + 1],
      left: (bounds[day] - startMs) / (endMs - startMs),
      width: (bounds[day + 1] - bounds[day]) / (endMs - startMs),
      percent,
      level: usageLevel(percent),
      usd: dollars(percent, top.window, input),
      running: input.nowMs < bounds[day + 1],
    });
  }
  return { startMs, endMs, segments };
}

export function buildUsageBar(input: UsageBarInput): UsageBarData {
  return input.range === '1d' ? sessionBar(input) : dailyBar(input, input.range === '7d' ? 7 : 14);
}
