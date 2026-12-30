/**
 * When each row on a quota card gets its capacity back.
 *
 * A card lists several limits at once — a 5-hour window, a weekly one, a
 * handful of manual reset credits — and the only one that governs what you can
 * do next is whichever recovers first. Reading five timestamps to find it is
 * the work this moves off the user.
 *
 * Pure and React-free: `nowMs` is passed in, the quota state is read
 * structurally, and nothing here imports the store.
 *
 * Related but deliberately separate from `buildTimelineLane` in
 * quotaTimelineModel.ts. That reads the same five shapes to pick *one* window
 * per credential — the longest that fits the visible span, because a fortnight
 * drawn from 5-hour windows is 67 unreadable slivers. This wants *every*
 * instant and the *soonest* of them. Same inputs, opposite selection rules;
 * merging them would mean one function with a mode flag and two sets of pinned
 * tests fighting each other.
 */

import { parseIsoToMs, relativeTimeParts } from '@/utils/quota';
import { HOUR_MS } from '@/utils/time/durations';
import type { QuotaProviderType } from './providers/types';

export interface QuotaRowInstant {
  /** Matches the React key of the row it belongs to. */
  rowId: string;
  atMs: number;
  kind: 'window' | 'credit';
}

/**
 * Row identity for a Codex reset credit.
 *
 * Exported so `CodexQuotaBody` can use one expression for both its React key
 * and its highlight comparison. Two copies of `credit.id || fallback` that
 * drift apart would put the emphasis on the wrong row, which is worse than no
 * emphasis at all.
 */
export function resetCreditRowId(
  credit: { id?: string; expiresAt?: string },
  index: number
): string {
  return credit.id || `${credit.expiresAt}-${index}`;
}

/* Structural shapes — the five provider states disagree about where a window
   lives, so each is read on its own terms rather than through a lossy
   normalized model. */

interface WindowLike {
  id?: string;
  resetAtMs?: number | null;
}

interface DollarWindowLike {
  key: string;
  resetsAt?: string | null;
}

interface ResetCreditLike {
  id?: string;
  status?: string;
  expiresAt?: string;
}

/** Row id used by the xAI weekly limit, which has no id of its own. */
export const XAI_WEEKLY_ROW_ID = 'xai:weekly';

const isUsableMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const collectRows = (rows: readonly WindowLike[], fallbackPrefix: string): QuotaRowInstant[] =>
  rows
    .map((row, index): QuotaRowInstant | null =>
      isUsableMs(row.resetAtMs)
        ? { rowId: row.id || `${fallbackPrefix}-${index}`, atMs: row.resetAtMs, kind: 'window' }
        : null
    )
    .filter((instant): instant is QuotaRowInstant => instant !== null);

/**
 * Every recovery instant on one credential, tagged with the row it belongs to.
 *
 * Only genuine capacity-return events are collected. The Codex subscription
 * renewal date and xAI's monthly billing rollover are excluded: a spend cap
 * turning over is not a rate limit lifting, and ranking cards by it would
 * answer a different question than the one being asked. Both still render
 * their own countdown.
 */
export function collectQuotaRowInstants(
  provider: QuotaProviderType,
  quota: unknown
): QuotaRowInstant[] {
  const state = quota as { status?: string } | undefined;
  if (!state || state.status !== 'success') return [];

  if (provider === 'claude' || provider === 'codex' || provider === 'devin') {
    const windows = collectRows((quota as { windows?: WindowLike[] }).windows ?? [], 'window');
    if (provider === 'claude') {
      // Dollar balances render separately from plan meters, but their resets
      // still return capacity and must participate in recovery sorting.
      const balances = ((quota as { dollarWindows?: DollarWindowLike[] }).dollarWindows ?? [])
        .map((balance): QuotaRowInstant | null => {
          const atMs = parseIsoToMs(balance.resetsAt);
          return atMs === null ? null : { rowId: balance.key, atMs, kind: 'window' };
        })
        .filter((instant): instant is QuotaRowInstant => instant !== null);
      return [...windows, ...balances];
    }
    if (provider !== 'codex') return windows;

    const credits = (
      (quota as { rateLimitResetCredits?: ResetCreditLike[] }).rateLimitResetCredits ?? []
    )
      .map((credit, index): QuotaRowInstant | null => {
        if (credit.status !== 'available') return null;
        const atMs = parseIsoToMs(credit.expiresAt);
        return atMs === null
          ? null
          : { rowId: resetCreditRowId(credit, index), atMs, kind: 'credit' };
      })
      .filter((instant): instant is QuotaRowInstant => instant !== null);

    return [...windows, ...credits];
  }

  if (provider === 'xai') {
    const billing = (
      quota as { billing?: { periodType?: string; resetAtMs?: number | null } | null }
    ).billing;
    if (!billing || billing.periodType !== 'weekly' || !isUsableMs(billing.resetAtMs)) return [];
    return [{ rowId: XAI_WEEKLY_ROW_ID, atMs: billing.resetAtMs, kind: 'window' }];
  }

  if (provider === 'antigravity' || provider === 'plugin') {
    // Buckets live inside groups; the grouping is a display concern here.
    const buckets = ((quota as { groups?: { buckets?: WindowLike[] }[] }).groups ?? []).flatMap(
      (group) => group.buckets ?? []
    );
    return collectRows(buckets, 'bucket');
  }

  if (provider === 'kimi') {
    return collectRows((quota as { rows?: WindowLike[] }).rows ?? [], 'row');
  }

  if (provider === 'meta') {
    const windows =
      (
        quota as {
          data?: {
            windows?: {
              id: 'window' | 'weekly';
              usedPercent: number | null;
              resetAt?: number;
            }[];
          };
        }
      ).data?.windows ?? [];

    // A reset is a recovery event only when the current window has consumed
    // capacity. In particular, 0% used must not make an otherwise healthy Meta
    // credential sort ahead of credentials that are actually blocked. Unknown
    // usage is not treated as 100% used either.
    return windows
      .filter(
        (window) =>
          typeof window.usedPercent === 'number' &&
          Number.isFinite(window.usedPercent) &&
          window.usedPercent > 0 &&
          isUsableMs(window.resetAt)
      )
      .map((window) => ({
        rowId: window.id,
        atMs: (window.resetAt as number) * 1000,
        kind: 'window' as const,
      }));
  }

  return [];
}

/**
 * The row that recovers first, or null when nothing is still pending.
 *
 * Instants at or before `now` are ignored — a window that already reset must
 * not keep the emphasis. Ties break on row id so the choice is deterministic
 * rather than dependent on collection order.
 */
export function pickSoonestRowId(
  instants: readonly QuotaRowInstant[],
  nowMs: number
): string | null {
  let best: QuotaRowInstant | null = null;
  for (const instant of instants) {
    if (instant.atMs <= nowMs) continue;
    if (
      best === null ||
      instant.atMs < best.atMs ||
      (instant.atMs === best.atMs && instant.rowId < best.rowId)
    ) {
      best = instant;
    }
  }
  return best?.rowId ?? null;
}

/**
 * The recovery row whose countdown should receive warning emphasis.
 *
 * A nearest reset that is still hours or days away is informational, not
 * urgent. Only the final hour is highlighted, and exactly one hour remaining
 * is deliberately excluded to match the "less than one hour" UI rule.
 */
export function pickUrgentRowId(
  instants: readonly QuotaRowInstant[],
  nowMs: number
): string | null {
  return pickSoonestRowId(
    instants.filter((instant) => instant.atMs - nowMs > 0 && instant.atMs - nowMs < HOUR_MS),
    nowMs
  );
}

/** One rate-limit window of a credential, reduced to what recovery depends on. */
export interface AccountWindow {
  id: string;
  /** Null when the provider did not say how much is used. */
  usedPercent: number | null;
  resetAtMs: number | null;
  /** False for model-scoped limits, which never block the whole account. */
  accountWide: boolean;
  /** Windows in one group block each other; groups recover independently. */
  group: string;
}

const ACCOUNT_WIDE_IDS: Partial<Record<QuotaProviderType, readonly string[]>> = {
  claude: ['five-hour', 'seven-day'],
  codex: ['five-hour', 'weekly', 'monthly'],
};

const finiteOrNull = (value: unknown): number | null => (isUsableMs(value) ? value : null);

/** The rate-limit windows of a loaded credential. Credits and balances are not windows. */
export function collectAccountWindows(
  provider: QuotaProviderType,
  quota: unknown
): AccountWindow[] {
  const state = quota as { status?: string } | undefined;
  if (!state || state.status !== 'success') return [];
  const build = (
    id: string,
    usedPercent: unknown,
    resetAtMs: unknown,
    accountWide = true,
    group = ''
  ): AccountWindow => ({
    id,
    usedPercent: finiteOrNull(usedPercent),
    resetAtMs: finiteOrNull(resetAtMs),
    accountWide,
    group,
  });
  const fields = quota as {
    windows?: (WindowLike & { usedPercent?: number | null; remainingPercent?: number | null })[];
    groups?: { id?: string; buckets?: (WindowLike & { remainingFraction?: number })[] }[];
    rows?: (WindowLike & { used?: number; limit?: number })[];
    billing?: {
      periodType?: string;
      usagePercent?: number | null;
      resetAtMs?: number | null;
    } | null;
    data?: { windows?: { id: string; usedPercent: number | null; resetAt?: number }[] };
  };

  if (provider === 'claude' || provider === 'codex') {
    return (fields.windows ?? []).map((window, index) => {
      const id = window.id || `window-${index}`;
      return build(
        id,
        window.usedPercent,
        window.resetAtMs,
        ACCOUNT_WIDE_IDS[provider]?.includes(id) ?? false
      );
    });
  }
  if (provider === 'devin') {
    return (fields.windows ?? []).map((window, index) =>
      build(
        window.id || `window-${index}`,
        typeof window.remainingPercent === 'number' ? 100 - window.remainingPercent : null,
        window.resetAtMs
      )
    );
  }
  if (provider === 'antigravity' || provider === 'plugin') {
    return (fields.groups ?? []).flatMap((group, groupIndex) =>
      (group.buckets ?? []).map((bucket, index) =>
        build(
          bucket.id || `bucket-${index}`,
          typeof bucket.remainingFraction === 'number'
            ? (1 - bucket.remainingFraction) * 100
            : null,
          bucket.resetAtMs,
          true,
          group.id || `group-${groupIndex}`
        )
      )
    );
  }
  if (provider === 'kimi') {
    return (fields.rows ?? []).map((row, index) =>
      build(
        row.id || `row-${index}`,
        row.limit && row.limit > 0 ? ((row.used ?? 0) / row.limit) * 100 : null,
        row.resetAtMs
      )
    );
  }
  if (provider === 'meta') {
    return (fields.data?.windows ?? []).map((window) =>
      build(
        window.id,
        window.usedPercent,
        typeof window.resetAt === 'number' ? window.resetAt * 1000 : null
      )
    );
  }
  if (provider === 'xai' && fields.billing?.periodType === 'weekly') {
    return [build(XAI_WEEKLY_ROW_ID, fields.billing.usagePercent, fields.billing.resetAtMs)];
  }
  return [];
}

const isSpent = (window: AccountWindow, nowMs: number): boolean =>
  window.accountWide &&
  window.usedPercent !== null &&
  window.usedPercent >= 100 &&
  // An unknown reset keeps the window spent; a passed one has already refilled it.
  (window.resetAtMs === null || window.resetAtMs > nowMs);

/**
 * When a credential next gets usable capacity back — the sort key for
 * "soonest recovery first". Null when that is unknown.
 *
 * A spent account-wide window blocks its group until it resets, so an earlier
 * 5-hour reset does not count while the weekly limit is spent. With several
 * spent windows the latest one decides. Otherwise the soonest upcoming reset of
 * a used window wins. Banked-reset expiry is never a recovery.
 */
export function nextRecoveryMs(
  provider: QuotaProviderType,
  quota: unknown,
  nowMs: number
): number | null {
  const groups = new Map<string, AccountWindow[]>();
  for (const window of collectAccountWindows(provider, quota)) {
    groups.set(window.group, [...(groups.get(window.group) ?? []), window]);
  }

  const soonest = (values: (number | null)[]): number | null => {
    const known = values.filter((value): value is number => value !== null && value > nowMs);
    return known.length ? Math.min(...known) : null;
  };

  const perGroup = [...groups.values()].map((windows) => {
    const spent = windows.filter((window) => isSpent(window, nowMs));
    if (spent.length) {
      return spent.some((window) => window.resetAtMs === null)
        ? null
        : Math.max(...spent.map((window) => window.resetAtMs as number));
    }
    const used = soonest(windows.filter((w) => w.usedPercent !== 0).map((w) => w.resetAtMs));
    // Meta reports a reset for untouched windows too; those give nothing back.
    if (provider === 'meta') {
      return soonest(windows.filter((w) => (w.usedPercent ?? 0) > 0).map((w) => w.resetAtMs));
    }
    return used ?? soonest(windows.map((w) => w.resetAtMs));
  });

  // Claude dollar balances are independent capacity; they cannot lift a spent plan limit.
  if (
    provider === 'claude' &&
    ![...groups.values()].flat().some((window) => isSpent(window, nowMs))
  ) {
    perGroup.push(
      soonest(
        collectQuotaRowInstants(provider, {
          ...(quota as object),
          windows: [],
        }).map((instant) => instant.atMs)
      )
    );
  }

  return soonest(perGroup);
}

const expiryFormatters = new Map<string, [Intl.DateTimeFormat, Intl.RelativeTimeFormat]>();

/** `Mon, Jan 4, 22:24, in 12d` — exact local time plus countdown. */
export function formatExactExpiry(atMs: number, nowMs: number, locale?: string): string {
  const key = locale ?? '';
  let formatters = expiryFormatters.get(key);
  if (!formatters) {
    formatters = [
      new Intl.DateTimeFormat(locale, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
      new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'narrow' }),
    ];
    expiryFormatters.set(key, formatters);
  }
  const { value, unit } = relativeTimeParts(atMs, nowMs);
  return `${formatters[0].format(atMs)}, ${formatters[1].format(value, unit)}`;
}
