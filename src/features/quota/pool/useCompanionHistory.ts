import { useEffect, useState } from 'react';
import { COMPANION_REFRESH_INTERVAL_MS } from '../hooks/useQuotaCompanion';
import { quotaCompanionApi, type CompanionHistoryCycle } from '@/services/api/quotaCompanion';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import type { QuotaFileEntry } from '../logic';
import { DAY } from './model';

export type AccountCycles = Record<string, CompanionHistoryCycle[]>;

const EMPTY: AccountCycles = {};

/**
 * The plugin serves history one account at a time, so each enabled account is
 * asked for by its auth_index. Keyed by the same id as `PoolAccount`.
 */
export function useCompanionHistory(
  entries: QuotaFileEntry[],
  apiBase: string,
  enabled: boolean
): AccountCycles {
  const accounts = JSON.stringify(
    entries
      .filter((entry) => !entry.file.disabled)
      .flatMap((entry) => {
        const authIndex = normalizeAuthIndex(entry.file['auth_index'] ?? entry.file.authIndex);
        return authIndex === null ? [] : [[getQuotaCacheKey(entry.file), authIndex]];
      })
  );
  const scope = `${apiBase}\0${accounts}`;
  const [state, setState] = useState<{ scope: string; cycles: AccountCycles }>({
    scope: '',
    cycles: EMPTY,
  });
  useEffect(() => {
    if (!enabled || !apiBase) return undefined;
    let current = true;
    const load = async () => {
      // Two weeks: the longest period plus the weekly cycle that precedes it.
      const since = new Date(Date.now() - 14 * DAY).toISOString().replace(/\.\d+Z$/, 'Z');
      const results = await Promise.all(
        (JSON.parse(accounts) as [string, string][]).map(async ([id, authIndex]) => {
          const result = await quotaCompanionApi.history(apiBase, { authIndex, since });
          return [id, result.data?.cycles ?? []] as const;
        })
      );
      if (current) setState({ scope, cycles: Object.fromEntries(results) });
    };
    void load();
    const timer = window.setInterval(() => void load(), COMPANION_REFRESH_INTERVAL_MS);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [accounts, apiBase, enabled, scope]);
  return state.scope === scope ? state.cycles : EMPTY;
}
