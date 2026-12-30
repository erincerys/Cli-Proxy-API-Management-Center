/**
 * One account's Quota Companion history. Cycles carry no account id, so each
 * bar has to ask for its own.
 */

import { useEffect, useState } from 'react';
import { quotaCompanionApi, type CompanionHistoryCycle } from '@/services/api/quotaCompanion';
import { useAuthStore } from '@/stores';
import { DAY_MS } from '@/utils/time/durations';
import { COMPANION_REFRESH_INTERVAL_MS } from '../hooks/useQuotaCompanion';

/** The longest range plus one weekly period, so a cycle that started earlier is included. */
const HISTORY_LOOKBACK_MS = 22 * DAY_MS;

export function useAccountHistory(
  authIndex: string | null,
  enabled: boolean
): CompanionHistoryCycle[] | null {
  const apiBase = useAuthStore((state) => state.apiBase);
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const active = enabled && connected && Boolean(apiBase) && Boolean(authIndex);
  const key = JSON.stringify([apiBase, authIndex]);
  const [held, setHeld] = useState<{ key: string; cycles: CompanionHistoryCycle[] } | null>(null);

  useEffect(() => {
    if (!active || !authIndex) return undefined;
    let cancelled = false;
    const load = async () => {
      const since = new Date(Date.now() - HISTORY_LOOKBACK_MS).toISOString();
      const result = await quotaCompanionApi.history(apiBase, { authIndex, since });
      // A failed read keeps the last good history.
      if (!cancelled && result.data) setHeld({ key, cycles: result.data.cycles });
    };
    void load();
    const timer = window.setInterval(() => void load(), COMPANION_REFRESH_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, apiBase, authIndex, key]);

  return active && held?.key === key ? held.cycles : null;
}
