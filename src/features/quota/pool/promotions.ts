/**
 * Capacity promotions reported by Quota Companion. A promotion multiplies a
 * provider's capacity from `start` (inclusive) to `end` (exclusive); overlapping
 * promotions multiply together.
 */
import type { CompanionPromotion } from '@/services/api/quotaCompanion';

export interface Promotion {
  provider: string;
  multiplier: number;
  start: number;
  end: number;
  label: string;
}

export function parsePromotions(raw: readonly CompanionPromotion[] | undefined): Promotion[] {
  return (raw ?? []).flatMap((item) => {
    const start = Date.parse(item.start);
    const end = Date.parse(item.end);
    if (!Number.isFinite(item.multiplier) || item.multiplier <= 0 || !(end > start)) return [];
    return [
      {
        provider: item.provider.trim().toLowerCase(),
        multiplier: item.multiplier,
        start,
        end,
        label: item.label,
      },
    ];
  });
}

export const activePromotions = (
  promotions: readonly Promotion[],
  provider: string,
  at: number
): Promotion[] => promotions.filter((p) => p.provider === provider && p.start <= at && at < p.end);

export const multiplierAt = (
  promotions: readonly Promotion[],
  provider: string,
  at: number
): number =>
  activePromotions(promotions, provider, at).reduce((product, p) => product * p.multiplier, 1);

/** Instants in (from, to] at which the provider's multiplier may change. */
export function promotionSteps(
  promotions: readonly Promotion[],
  provider: string,
  from: number,
  to: number
): number[] {
  const steps = promotions
    .filter((p) => p.provider === provider)
    .flatMap((p) => [p.start, p.end])
    .filter((at) => at > from && at <= to);
  return [...new Set(steps)].sort((a, b) => a - b);
}

/** Multiplier averaged over [from, to], weighted by how long each value applied. */
export function averageMultiplier(
  promotions: readonly Promotion[],
  provider: string,
  from: number,
  to: number
): number {
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from))
    return multiplierAt(promotions, provider, Number.isFinite(to) ? to : from);
  const edges = [from, ...promotionSteps(promotions, provider, from, to), to];
  let weighted = 0;
  for (let i = 1; i < edges.length; i++)
    weighted += multiplierAt(promotions, provider, edges[i - 1]) * (edges[i] - edges[i - 1]);
  return weighted / (to - from);
}
