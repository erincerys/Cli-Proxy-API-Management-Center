/**
 * Quota Companion's Antigravity reading → the card's quota groups.
 * React-free / SCSS-free. The reading comes from the CLIProxyAPI plugin; no
 * Google endpoint is involved.
 */
import type { CompanionReading, CompanionWindow } from '@/services/api/quotaCompanion';
import type {
  AntigravityQuotaBucket,
  AntigravityQuotaGroup,
  AntigravityQuotaState,
  AuthFileItem,
} from '@/types';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { getQuotaCacheKey } from '@/utils/quota/identity';

export type AntigravityReadingState = AntigravityQuotaState & {
  /** When the plugin took the reading; the card shows its age. */
  observedAt?: string;
};

const GROUPS = [
  { scope: 'gemini', label: 'Gemini models' },
  { scope: '3p', label: 'Claude and GPT models' },
];
const WINDOWS = [
  { hours: 5, window: '5h', label: '5-hour limit' },
  { hours: 168, window: 'weekly', label: 'Weekly limit' },
];

export function findAntigravityReading(
  file: AuthFileItem,
  readings: readonly CompanionReading[],
  allowUnindexed = true
): CompanionReading | null {
  const authIndex = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
  if (authIndex !== null) {
    const exact = readings.find((r) => r.provider === 'antigravity' && r.auth_index === authIndex);
    if (exact) return exact;
  }
  if (!allowUnindexed) return null;
  return readings.find((r) => r.provider === 'antigravity' && !r.auth_index) ?? null;
}

const resetMs = (window: CompanionWindow | undefined): number | null => {
  const at = window ? Date.parse(window.resets_at) : NaN;
  return Number.isFinite(at) ? at : null;
};

export function antigravityGroupsFromReading(
  reading: CompanionReading,
  now: number
): AntigravityQuotaGroup[] {
  return GROUPS.flatMap(({ scope, label }) => {
    const find = (hours: number) =>
      reading.windows.find((w) => w.scope === scope && w.period_hours === hours);
    const weekly = find(168);
    const weeklyReset = resetMs(weekly);
    // A spent week blocks the five-hour limit until the week resets.
    const spent =
      weekly !== undefined &&
      weekly.used_percent >= 100 &&
      (weeklyReset === null || weeklyReset > now);
    const buckets = WINDOWS.flatMap<AntigravityQuotaBucket>((kind) => {
      const source = find(kind.hours);
      if (!source || !Number.isFinite(source.used_percent)) return [];
      const blocked = spent && kind.hours === 5;
      const own = resetMs(source);
      const at = blocked && weeklyReset !== null ? Math.max(weeklyReset, own ?? 0) : own;
      return [
        {
          id: source.id,
          label: kind.label,
          window: kind.window,
          remainingFraction: blocked ? 0 : Math.max(0, Math.min(1, 1 - source.used_percent / 100)),
          resetTime: at === null ? undefined : new Date(at).toISOString(),
          resetAtMs: at,
          periodHours: kind.hours,
        },
      ];
    });
    return buckets.length ? [{ id: scope, label, buckets }] : [];
  });
}

/**
 * Put newer readings into the card cache for their accounts. Returns `previous`
 * itself when nothing changes; a card being refreshed is left alone.
 */
export function applyAntigravityReadings(
  previous: Record<string, AntigravityReadingState>,
  files: readonly AuthFileItem[],
  readings: readonly CompanionReading[],
  now: number
): Record<string, AntigravityReadingState> {
  let next = previous;
  const allowUnindexed = files.length === 1;
  for (const file of files) {
    const reading = findAntigravityReading(file, readings, allowUnindexed);
    if (!reading) continue;
    const key = getQuotaCacheKey(file);
    const current = previous[key];
    if (current?.status === 'loading') continue;
    if (current?.observedAt && Date.parse(current.observedAt) > Date.parse(reading.observed_at))
      continue;
    const groups = antigravityGroupsFromReading(reading, now);
    if (!groups.length) continue;
    if (
      current?.status === 'success' &&
      current.observedAt === reading.observed_at &&
      JSON.stringify(current.groups) === JSON.stringify(groups)
    )
      continue;
    if (next === previous) next = { ...previous };
    next[key] = {
      status: 'success',
      groups,
      subscription: null,
      serverTimeOffsetMs: null,
      observedAt: reading.observed_at,
    };
  }
  return next;
}
