import type {
  AuthFileItem,
  ClaudeQuotaState,
  CodexQuotaState,
  CodexQuotaWindow,
  DevinQuotaState,
  MetaQuotaState,
  KimiQuotaState,
  AntigravityQuotaState,
  XaiQuotaState,
} from '@/types';
import type { CompanionReading } from '@/services/api/quotaCompanion';
import { readPassiveQuotaWindows } from '@/services/api/quotaSignals';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import { formatInstantShort } from '@/utils/quota/relativeTime';
import { parseIsoToMs } from '@/utils/quota/resetInstants';
import type { QuotaFileEntry } from '../logic';
import type { QuotaCardState } from '../providers';
import { DAY, HOUR, clamp, type PoolAccount, type PoolWindow } from './model';

/** ISO string or epoch ms. */
export function parseQuotaTimestamp(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  return parseIsoToMs(value);
}

/** An undated stored reading never displaces a fetched one. */
export const shouldUseStoredQuota = (storedMs: number | null, fetchedMs: number | null): boolean =>
  storedMs !== null && (fetchedMs === null || storedMs > fetchedMs);

const readStoredObservedAt = (quota: unknown): number | null => {
  if (!quota || typeof quota !== 'object') return null;
  const fields = quota as Record<string, unknown>;
  return parseQuotaTimestamp(fields.observed_at) ?? parseQuotaTimestamp(fields.observedAt);
};

/**
 * Overlay Quota Companion's Claude/Codex signals on files whose stored quota is
 * older or undated. Returns `files` itself when nothing changes.
 */
export function mergeCompanionReadingsIntoFiles(
  files: AuthFileItem[],
  readings: readonly CompanionReading[]
): AuthFileItem[] {
  const newest = new Map<string, { reading: CompanionReading; observedMs: number }>();
  for (const reading of readings) {
    const provider = reading.provider.toLowerCase();
    if (provider !== 'claude' && provider !== 'codex') continue;
    const observedMs = parseQuotaTimestamp(reading.observed_at);
    if (!reading.auth_index || observedMs === null) continue;
    if (!reading.signals || Object.keys(reading.signals).length === 0) continue;
    const key = `${provider}:${reading.auth_index}`;
    const known = newest.get(key);
    if (!known || observedMs > known.observedMs) newest.set(key, { reading, observedMs });
  }

  let changed = false;
  const merged = files.map((file) => {
    const provider = String(file.type ?? file.provider ?? '')
      .trim()
      .toLowerCase();
    const authIndex = normalizeAuthIndex(file.auth_index ?? file.authIndex);
    const match = newest.get(`${provider}:${authIndex}`);
    if (!match) return file;
    const storedMs = readStoredObservedAt(file.quota);
    if (storedMs !== null && match.observedMs <= storedMs) return file;
    changed = true;
    const stored = file.quota as { signals?: Record<string, unknown> } | null | undefined;
    return {
      ...file,
      quota: {
        observed_at: match.reading.observed_at,
        signals: { ...stored?.signals, ...match.reading.signals },
      },
    };
  });
  return changed ? merged : files;
}

/**
 * Claude/Codex windows to show: the newer of the stored and the fetched reading.
 * A newer stored reading replaces only the windows it carries.
 */
export function resolveQuotaReading(
  entry: QuotaFileEntry,
  quota: QuotaCardState | undefined
): { windows: CodexQuotaWindow[]; observedAtMs: number | null } {
  const state = quota as ClaudeQuotaState | CodexQuotaState | undefined;
  const fetched: CodexQuotaWindow[] = state?.windows ?? [];
  const fetchedMs = parseQuotaTimestamp(state?.observedAt);
  const stored = readPassiveQuotaWindows(entry.file.quota, entry.type).map((window) => ({
    ...window,
    label: window.id,
    resetLabel: window.resetAtMs === null ? '-' : formatInstantShort(window.resetAtMs),
  }));
  const storedMs = readStoredObservedAt(entry.file.quota);
  if (!stored.length) return { windows: fetched, observedAtMs: fetchedMs };
  if (!fetched.length) return { windows: stored, observedAtMs: storedMs };
  if (!shouldUseStoredQuota(storedMs, fetchedMs)) {
    return { windows: fetched, observedAtMs: fetchedMs };
  }
  const byId = new Map(stored.map((window) => [window.id, window]));
  return {
    windows: [
      ...fetched.map((window) => {
        const newer = byId.get(window.id);
        if (!newer) return window;
        const { usedPercent, resetAtMs, periodHours, resetLabel } = newer;
        return { ...window, usedPercent, resetAtMs, periodHours, resetLabel };
      }),
      ...stored.filter((window) => !fetched.some((known) => known.id === window.id)),
    ],
    observedAtMs: storedMs,
  };
}

export function normalizeAccount(
  entry: QuotaFileEntry,
  quota: QuotaCardState | undefined,
  now: number
): PoolAccount | null {
  if (entry.file.disabled) return null;
  const plan = quota && 'planType' in quota ? quota.planType : entry.file.planType;
  // Weighting is a product convention, not a claim about token-equivalent limits.
  const capacity =
    entry.type === 'codex' && typeof plan === 'string' && /pro[ _-]?max/i.test(plan) ? 250 : 100;
  const windows: PoolWindow[] = [];
  const add = (
    id: string,
    remaining: number | null | undefined,
    reset: number | null | undefined,
    hours?: number | null
  ) => {
    if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return;
    const resetAt = typeof reset === 'number' && Number.isFinite(reset) && reset > 0 ? reset : null;
    windows.push({
      id,
      remaining:
        resetAt !== null && resetAt <= now ? capacity : (clamp(remaining) * capacity) / 100,
      resetAt,
      durationMs: hours ? hours * HOUR : undefined,
      repeatMs: hours && hours * HOUR >= DAY ? hours * HOUR : undefined,
    });
  };
  // Windows retained through a failed refresh still count.
  if (entry.type === 'claude' || entry.type === 'codex') {
    resolveQuotaReading(entry, quota)
      .windows.filter((w) =>
        [
          'five-hour',
          'seven-day',
          'weekly',
          ...(entry.type === 'codex' ? ['monthly'] : []),
        ].includes(w.id)
      )
      .forEach((w) =>
        add(w.id, w.usedPercent == null ? null : 100 - w.usedPercent, w.resetAtMs, w.periodHours)
      );
  } else if (quota) {
    if (entry.type === 'devin') {
      (quota as DevinQuotaState).windows.forEach((w) =>
        add(w.id, w.remainingPercent, w.resetAtMs, w.periodHours)
      );
    } else if (entry.type === 'meta') {
      (quota as MetaQuotaState).data?.windows.forEach((w) =>
        add(
          w.id,
          w.usedPercent === null ? null : 100 - w.usedPercent,
          w.resetAt ? w.resetAt * 1000 : null,
          w.id === 'weekly' ? 168 : (w.durationMinutes ?? 0) / 60
        )
      );
    } else if (entry.type === 'kimi') {
      (quota as KimiQuotaState).rows.forEach((w) =>
        add(w.id, w.limit > 0 ? 100 * (1 - w.used / w.limit) : null, w.resetAtMs, w.periodHours)
      );
    } else if (entry.type === 'xai') {
      const billing = (quota as XaiQuotaState).billing;
      if (billing?.periodType === 'weekly')
        add(
          'weekly',
          billing.usagePercent === null ? null : 100 - billing.usagePercent,
          billing.resetAtMs,
          billing.periodHours ?? 168
        );
    } else {
      // Conservative all-model envelope. Per-model details stay available in Accounts.
      (quota as AntigravityQuotaState).groups
        .flatMap((g) => g.buckets)
        .forEach((w, i) =>
          add(
            `bucket-${i}`,
            w.remainingFraction == null ? null : w.remainingFraction * 100,
            w.resetAtMs,
            w.periodHours
          )
        );
    }
  }
  // Without its weekly window a Claude account's usable capacity is unknown.
  if (entry.type === 'claude') {
    const hasFiveHour = windows.some((w) => w.id === 'five-hour');
    const hasWeekly = windows.some((w) => w.id === 'seven-day');
    if (hasFiveHour && !hasWeekly) windows.length = 0;
  }
  const snapshot = entry.file.cooldownSnapshot;
  const credentialCooldowns = (snapshot?.records ?? []).filter(
    (record) => record.scope === 'credential'
  );
  const blockedUntil = Math.max(
    0,
    ...credentialCooldowns.map((record) => {
      const absolute = Date.parse(record.retryAt);
      return Number.isFinite(absolute)
        ? absolute
        : (snapshot?.receivedAtMs ?? now) + record.remainingSeconds * 1000;
    })
  );
  return {
    id: getQuotaCacheKey(entry.file),
    provider: entry.type,
    capacity,
    windows,
    blockedUntil: blockedUntil > now ? blockedUntil : undefined,
  };
}
