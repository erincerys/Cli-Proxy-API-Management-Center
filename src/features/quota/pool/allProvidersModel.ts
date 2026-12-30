/**
 * All providers as one pool, in percent of their combined dollar value.
 *
 * Each provider's quota points (already weighted by plan size) are worth
 * `usdPerPoint`. Demand is in dollars per hour: while a provider is dry its
 * demand moves to the providers that still have quota, in proportion to what
 * they have left, and returns once it resets. With every provider dry the demand
 * is lost, not queued.
 */
import type { CompanionValueEntry } from '@/services/api/quotaCompanion';
import { createSimulation, HOUR, type Pool, type Vertex } from './model';
import { averageMultiplier, multiplierAt, promotionSteps, type Promotion } from './promotions';

export interface ProviderInput {
  pool: Pool;
  /** Demand in unpromoted points per hour; null while still unmeasured. */
  burn: number | null;
  /** Dollar value of one unpromoted point; null when unknown. */
  usdPerPoint: number | null;
}

export interface AllProvidersProjection {
  included: string[];
  omitted: { provider: string; reason: 'value' | 'quota' }[];
  /** Values are percent of the combined capacity at that instant. */
  points: Vertex[];
  emptyAt: number | null;
  /** Percent available now; null when no provider is included. */
  available: number | null;
  /** Measured demand, before `usageFactor`, in percent of capacity now per hour. */
  burn: number | null;
}

/** Five-hour ("primary") values are on another scale and are never used. */
const LONG_WINDOW = /^secondary(\/|$)|seven[_-]day$|weekly$|^monthly$/i;

/**
 * Dollar value of one unpromoted point. The plugin's figure was measured while
 * promotions may have been running, so it is divided by their time-weighted
 * multiplier over the sampled period.
 */
export function providerPointValue(
  values: readonly CompanionValueEntry[] | undefined,
  provider: string,
  promotions: readonly Promotion[]
): number | null {
  const [best] = (values ?? [])
    .filter(
      (v) =>
        v.provider.toLowerCase() === provider &&
        LONG_WINDOW.test(v.window) &&
        typeof v.usd_per_point === 'number' &&
        Number.isFinite(v.usd_per_point) &&
        v.usd_per_point > 0
    )
    .sort((a, b) => b.sample_points - a.sample_points);
  if (!best) return null;
  return (
    best.usd_per_point! /
    averageMultiplier(promotions, provider, Date.parse(best.from), Date.parse(best.to))
  );
}

const DRY = 1e-6;
const MAX_STEPS = 20_000;

export function projectAllProviders(
  inputs: readonly ProviderInput[],
  now: number,
  until: number,
  promotions: readonly Promotion[] = [],
  usageFactor = 1
): AllProvidersProjection {
  const omitted: AllProvidersProjection['omitted'] = [];
  const members = inputs.flatMap(({ pool, burn, usdPerPoint }) => {
    if (usdPerPoint === null || !(usdPerPoint > 0)) {
      omitted.push({ provider: pool.provider, reason: 'value' });
      return [];
    }
    if (pool.unknown) {
      omitted.push({ provider: pool.provider, reason: 'quota' });
      return [];
    }
    const measured = burn !== null || usageFactor === 0;
    return [
      {
        pool,
        usd: usdPerPoint,
        measured,
        burnKnown: burn !== null,
        measuredDemand: Math.max(0, burn ?? 0) * usdPerPoint,
        demand: Math.max(0, (burn ?? 0) * usageFactor) * usdPerPoint,
        simulation: createSimulation(pool, now, until),
      },
    ];
  });
  const included = members.map((m) => m.pool.provider);
  if (!members.length)
    return { included, omitted, points: [], emptyAt: null, available: null, burn: null };

  const factor = (index: number, at: number) =>
    multiplierAt(promotions, members[index].pool.provider, at);
  const dollars = (at: number) =>
    members.map((m, i) => m.simulation.total(at) * factor(i, at) * m.usd);
  const capacity = (at: number) =>
    members.reduce((sum, m, i) => sum + m.pool.capacity * factor(i, at) * m.usd, 0);
  const capacityNow = capacity(now);
  const percent = (at: number) =>
    Math.min(100, (dollars(at).reduce((a, b) => a + b, 0) / capacity(at)) * 100);
  const vertex = (at: number, kind: Vertex['kind']): Vertex => ({
    at,
    value: percent(at),
    kind,
    // Relative capacity, so the drain rate follows promotions.
    multiplier: capacity(at) / capacityNow,
  });

  const measured = members.every((m) => m.measured);
  const demand = members.reduce((sum, m) => sum + m.measuredDemand, 0);
  const summary = {
    included,
    omitted,
    available: percent(now),
    burn: members.every((m) => m.burnKnown) ? (demand / capacityNow) * 100 : null,
  };
  const points: Vertex[] = [vertex(now, 'now')];
  if (!measured) return { ...summary, points, emptyAt: null };

  const events = [
    ...new Set(
      members.flatMap((m) => [
        ...m.simulation.resetTimes,
        ...promotionSteps(promotions, m.pool.provider, now, until),
      ])
    ),
  ].sort((a, b) => a - b);
  let cursor = now;
  let next = 0;
  let emptyAt: number | null = dollars(now).every((d) => d <= DRY) ? now : null;

  for (let step = 0; cursor < until && step < MAX_STEPS; step++) {
    const left = dollars(cursor);
    const live = left.map((d) => d > DRY);
    const liveTotal = left.reduce((sum, d, i) => sum + (live[i] ? d : 0), 0);
    const spill = members.reduce((sum, m, i) => sum + (live[i] ? 0 : m.demand), 0);
    const rates = members.map((m, i) => (live[i] ? m.demand + (spill * left[i]) / liveTotal : 0));
    const boundary = Math.min(until, events[next] ?? until);
    let end = boundary;
    // Shares move as providers drain, so re-split spilled demand at least hourly.
    if (spill > 0 && live.filter(Boolean).length > 1) end = Math.min(end, cursor + HOUR);
    // Whole milliseconds, rounded up, so that an exhaustion step always advances.
    rates.forEach((rate, i) => {
      if (rate > 0) end = Math.min(end, Math.ceil(cursor + (left[i] / rate) * HOUR - 0.001));
    });
    const hours = (end - cursor) / HOUR;
    members.forEach((m, i) => {
      if (rates[i] > 0) m.simulation.spend((rates[i] * hours) / m.usd / factor(i, cursor), cursor);
    });

    // State just before any event at `end`, then the event itself.
    const spent = members.map((m, i) => m.simulation.total(cursor) * factor(i, cursor) * m.usd);
    const wasLive = liveTotal > 0;
    const dry = spent.every((d) => d <= DRY);
    const before = Math.min(100, (spent.reduce((a, b) => a + b, 0) / capacity(cursor)) * 100);
    points.push({
      at: end,
      value: dry ? 0 : before,
      kind: dry && wasLive ? 'empty' : 'drain',
      multiplier: capacity(cursor) / capacityNow,
    });
    if (dry && wasLive && emptyAt === null) emptyAt = end;

    if (next < events.length && end >= events[next]) {
      const at = events[next++];
      const stepped = members.map((m, i) => m.simulation.total(cursor) * factor(i, at) * m.usd);
      const repriced = Math.min(100, (stepped.reduce((a, b) => a + b, 0) / capacity(at)) * 100);
      if (Math.abs(repriced - before) > 0.00001)
        points.push({
          at,
          value: repriced,
          kind: 'promotion',
          multiplier: capacity(at) / capacityNow,
        });
      members.forEach((m) => m.simulation.reset(at));
      const boost = percent(at) - repriced;
      if (boost > 0.00001) points.push({ ...vertex(at, 'reset'), boost });
    }
    cursor = end;
  }
  return { ...summary, points, emptyAt };
}
