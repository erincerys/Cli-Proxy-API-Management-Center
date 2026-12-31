/**
 * Per-provider totals for the summary cards. React-free.
 */

import type { AnthropicResetGrant } from '@/services/api/claudeResetGrants';
import type { CodexRateLimitResetCredit } from '@/types';
import { parseIsoToMs } from '@/utils/quota/resetInstants';
import type { QuotaFileEntry } from '../logic';
import type { QuotaProviderType } from '../providers/types';
import { collectAccountWindows, nextRecoveryMs, type AccountWindow } from '../resetSchedule';

export const BANKED_KINDS = ['five_hour', 'weekly', 'fable', 'full'] as const;
export type BankedKind = (typeof BANKED_KINDS)[number];

export interface BankedGroup {
  count: number;
  soonestExpiryMs: number | null;
}

export interface SummaryAccount {
  name: string;
  /** Percent left of the tightest account-wide limit; null when unknown. */
  remaining: number | null;
}

export interface ProviderSummary {
  provider: QuotaProviderType;
  accounts: SummaryAccount[];
  /** Mean over accounts with a reading; null when none has one. */
  remaining: number | null;
  soonestResetMs: number | null;
  banked: Record<BankedKind, BankedGroup>;
}

/** Which summary group a grant belongs to, or null when it names no window. */
export function bankedKind(clears: AnthropicResetGrant['clears']): BankedKind | null {
  const weekly = clears.includes('seven_day');
  const fable = clears.includes('seven_day_overage_included');
  if (clears.includes('five_hour')) return weekly || fable ? 'full' : 'five_hour';
  if (weekly) return 'weekly';
  return fable ? 'fable' : null;
}

/** Each group is as full as its tightest window; independent groups are averaged. */
function accountRemaining(windows: readonly AccountWindow[], nowMs: number): number | null {
  const groups = new Map<string, number>();
  for (const window of windows) {
    if (!window.accountWide || window.usedPercent === null) continue;
    const refilled = window.resetAtMs !== null && window.resetAtMs <= nowMs;
    const left = refilled ? 100 : Math.max(0, Math.min(100, 100 - window.usedPercent));
    groups.set(window.group, Math.min(left, groups.get(window.group) ?? 100));
  }
  if (!groups.size) return null;
  return [...groups.values()].reduce((sum, left) => sum + left, 0) / groups.size;
}

export function buildProviderSummaries(
  entries: readonly QuotaFileEntry[],
  quotaFor: (entry: QuotaFileEntry) => unknown,
  grantsFor: (entry: QuotaFileEntry) => readonly AnthropicResetGrant[],
  nowMs: number
): ProviderSummary[] {
  const summaries = new Map<QuotaProviderType, ProviderSummary>();
  for (const entry of entries) {
    let summary = summaries.get(entry.type);
    if (!summary) {
      summary = {
        provider: entry.type,
        accounts: [],
        remaining: null,
        soonestResetMs: null,
        banked: {
          five_hour: { count: 0, soonestExpiryMs: null },
          weekly: { count: 0, soonestExpiryMs: null },
          fable: { count: 0, soonestExpiryMs: null },
          full: { count: 0, soonestExpiryMs: null },
        },
      };
      summaries.set(entry.type, summary);
    }
    const quota = quotaFor(entry);
    summary.accounts.push({
      name: entry.file.name,
      remaining: accountRemaining(collectAccountWindows(entry.type, quota), nowMs),
    });
    const reset = nextRecoveryMs(entry.type, quota, nowMs);
    if (reset !== null) {
      summary.soonestResetMs = Math.min(reset, summary.soonestResetMs ?? reset);
    }

    const bank = (kind: BankedKind, count: number, endsAt: string | null | undefined) => {
      const expiry = parseIsoToMs(endsAt);
      if (count <= 0 || (expiry !== null && expiry <= nowMs)) return;
      const group = summary.banked[kind];
      group.count += count;
      if (expiry !== null) {
        group.soonestExpiryMs = Math.min(expiry, group.soonestExpiryMs ?? expiry);
      }
    };
    if (entry.type === 'claude') {
      for (const grant of grantsFor(entry)) {
        const kind = bankedKind(grant.clears);
        if (kind) bank(kind, grant.resetsLeft, grant.endsAt);
      }
    } else if (entry.type === 'codex') {
      const credits = (quota as { rateLimitResetCredits?: CodexRateLimitResetCredit[] } | undefined)
        ?.rateLimitResetCredits;
      for (const credit of credits ?? []) {
        if (credit.status === 'available') bank('full', 1, credit.expiresAt);
      }
    }
  }
  return [...summaries.values()].map((summary) => {
    const known = summary.accounts.flatMap((a) => (a.remaining === null ? [] : [a.remaining]));
    return {
      ...summary,
      remaining: known.length ? known.reduce((sum, left) => sum + left, 0) / known.length : null,
    };
  });
}
