/**
 * Burn rates over days, from Quota Companion's per-account quota cycles.
 * Only windows lasting a day or more are used: a five-hour percentage point is
 * not comparable with a weekly one.
 */
import type { CompanionHistoryCycle } from '@/services/api/quotaCompanion';
import { DAY, HOUR, type Pool } from './model';

interface WindowHistory {
  duration: number;
  cycles: { at: number; used: number }[][];
}

function groupByWindow(cycles: readonly CompanionHistoryCycle[], now: number): WindowHistory[] {
  const windows = new Map<string, WindowHistory>();
  for (const cycle of cycles) {
    const group = windows.get(cycle.window) ?? { duration: 0, cycles: [] };
    const duration = Date.parse(cycle.end) - Date.parse(cycle.start);
    if (duration > group.duration) group.duration = duration;
    group.cycles.push(
      cycle.points
        .map(([time, used]) => ({ at: Date.parse(time), used }))
        .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.used) && p.at <= now)
        .sort((a, b) => a.at - b.at)
    );
    windows.set(cycle.window, group);
  }
  return [...windows.values()].filter((group) => group.duration >= DAY);
}

/**
 * One account's use of a window, in percent per hour. Counts only rises past the
 * running peak of a cycle, so nothing is counted across a reset. Null unless the
 * observations span at least half of the requested period.
 */
function windowRate(
  group: WindowHistory,
  now: number,
  hours: number,
  multiplier: (at: number) => number
): number | null {
  const from = now - hours * HOUR;
  const times = group.cycles.flat().map((p) => p.at);
  if (!times.length) return null;
  const start = Math.max(from, Math.min(...times));
  const span = Math.max(...times) - start;
  if (span < (hours * HOUR) / 2) return null;
  let used = 0;
  let pairs = 0;
  for (const points of group.cycles) {
    let peak = points[0]?.used ?? 0;
    for (let i = 1; i < points.length; i++) {
      const previous = points[i - 1];
      const current = points[i];
      if (current.at <= from) {
        peak = Math.max(peak, current.used);
        continue;
      }
      pairs++;
      if (current.used <= peak) continue;
      // A rise that began before the period counts only for its share inside it.
      const inside =
        previous.at >= from ? 1 : (current.at - from) / Math.max(1, current.at - previous.at);
      used += (current.used - peak) * inside * multiplier(current.at);
      peak = current.used;
    }
  }
  return pairs ? (used * HOUR) / span : null;
}

/**
 * Pool demand in unpromoted points per hour, or null while any account lacks the
 * history to measure it. An account with several long windows counts the busiest.
 */
export function poolBurnFromHistory(
  pool: Pool,
  cyclesByAccount: Record<string, CompanionHistoryCycle[] | undefined>,
  now: number,
  hours: number,
  multiplier: (at: number) => number = () => 1
): number | null {
  let total = 0;
  for (const account of pool.accounts) {
    const rates = groupByWindow(cyclesByAccount[account.id] ?? [], now).map((group) =>
      windowRate(group, now, hours, multiplier)
    );
    if (!rates.length || rates.some((rate) => rate === null)) return null;
    total += (Math.max(...(rates as number[])) * account.capacity) / 100;
  }
  return pool.accounts.length ? total : null;
}
