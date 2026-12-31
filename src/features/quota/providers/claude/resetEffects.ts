/**
 * What spending a banked reset would do, derived from the card's cached list.
 * Display only: the spend itself re-reads eligibility first. React-free.
 */

import type { AnthropicResetGrant, AnthropicResetWindow } from '@/services/api/claudeResetGrants';

export const RESET_WINDOW_BY_ROW_ID: Readonly<Record<string, AnthropicResetWindow>> = {
  'five-hour': 'five_hour',
  'seven-day': 'seven_day',
  'seven-day-fable': 'seven_day_overage_included',
};

export const RESET_WINDOW_LABEL_KEYS: Record<AnthropicResetWindow, string> = {
  five_hour: 'claude_quota.five_hour',
  seven_day: 'claude_quota.seven_day',
  seven_day_overage_included: 'claude_quota.seven_day_fable',
};

export interface EffectWindow {
  id: string;
  label: string;
  labelKey?: string;
  usedPercent: number | null;
  resetAtMs?: number | null;
}

/** Unspent, unexpired grants that name this window, soonest expiry first. */
export function grantsClearing(
  grants: readonly AnthropicResetGrant[],
  window: AnthropicResetWindow,
  nowMs: number
): AnthropicResetGrant[] {
  const expiry = (grant: AnthropicResetGrant) =>
    grant.endsAt ? Date.parse(grant.endsAt) : Number.POSITIVE_INFINITY;
  return grants
    .filter((g) => g.resetsLeft > 0 && g.clears.includes(window) && expiry(g) > nowMs)
    .sort((a, b) => expiry(a) - expiry(b));
}

export function describeReset(
  grants: readonly AnthropicResetGrant[],
  grantId: string,
  windows: readonly EffectWindow[],
  nowMs: number
) {
  const grant = grants.find((item) => item.id === grantId);
  const clears = grant?.clears ?? [];
  const staysLimited = windows.filter((window) => {
    const target = RESET_WINDOW_BY_ROW_ID[window.id];
    return (
      window.usedPercent !== null &&
      window.usedPercent >= 100 &&
      !(typeof window.resetAtMs === 'number' && window.resetAtMs <= nowMs) &&
      !(target && clears.includes(target))
    );
  });
  const total = grants.reduce((sum, item) => sum + item.resetsLeft, 0);
  return {
    /** Null when the grant is no longer listed, so its effect is unknown. */
    clears: grant ? clears : null,
    staysLimited,
    leftInGrant: grant ? Math.max(0, grant.resetsLeft - 1) : null,
    leftTotal: grant ? Math.max(0, total - 1) : null,
    expiresAtMs: grant?.endsAt ? Date.parse(grant.endsAt) : null,
  };
}
