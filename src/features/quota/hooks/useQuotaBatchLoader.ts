/**
 * 混合提供商批量额度加载（原 useQuotaLoader 的跨分区泛化）。
 *
 * 保留的三道守卫与旧实现逐一对应：
 * - loadingRef：并发批量加载去重；
 * - requestIdRef：被超越的响应直接丢弃；
 * - cacheGeneration：断线重连后过期请求不得写入新会话缓存。
 * 提交按 provider 分组进行 —— 快的提供商先落地，不等慢的。
 */

import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } from '@/stores';
import { getStatusFromError } from '@/utils/quota';
import { getQuotaCacheKey } from '@/utils/quota/identity';
import type { QuotaFileEntry } from '../logic';
import {
  QUOTA_ADAPTERS,
  getQuotaSetter,
  type QuotaAdapter,
  type QuotaCardState,
} from '../providers';
import { enrichQuotaInBackground } from '../quotaEnrichment';
import type { QuotaProviderType } from '../providers/types';

interface BatchFetchResult {
  name: string;
  cacheKey: string;
  status: 'success' | 'error';
  data?: unknown;
  error?: string;
  errorStatus?: number;
}

const AUTO_REFRESH_MS = 30_000;

/** Re-read the stored numbers on a timer. Never calls a provider. */
export function startQuotaAutoRefresh(
  loadFiles: (options: { background: boolean }) => unknown
): () => void {
  const timer = window.setInterval(() => void loadFiles({ background: true }), AUTO_REFRESH_MS);
  return () => window.clearInterval(timer);
}

/** Whether a card state holds anything worth keeping on screen. */
export function hasQuotaData(quota: QuotaCardState | undefined): boolean {
  if (!quota) return false;
  const fields = quota as unknown as Record<string, unknown>;
  const lists = ['windows', 'rows', 'groups', 'summary', 'dollarWindows', 'rateLimitResetCredits'];
  const values = [
    'billing',
    'data',
    'subscription',
    'plan',
    'planType',
    'planEndMs',
    'extraUsage',
    'creditBalance',
    'creditsUnlimited',
    'subscriptionActiveUntil',
    'rateLimitResetCreditsAvailableCount',
  ];
  return (
    lists.some((key) => Array.isArray(fields[key]) && fields[key].length > 0) ||
    values.some((key) => Boolean(fields[key]) || fields[key] === 0)
  );
}

/** Loading state that keeps the previous numbers on screen. */
export const buildRefreshingQuotaState = (
  adapter: QuotaAdapter,
  previous: QuotaCardState | undefined
): QuotaCardState => ({ ...(previous ?? adapter.buildLoadingState()), status: 'loading' });

/** Error state that keeps the previous numbers, marked stale. */
export const buildFailedQuotaState = (
  adapter: QuotaAdapter,
  previous: QuotaCardState | undefined,
  message: string,
  errorStatus?: number
): QuotaCardState => {
  if (!previous || !hasQuotaData(previous)) return adapter.buildErrorState(message, errorStatus);
  const retained: QuotaCardState & { stale: boolean } = {
    ...previous,
    status: 'error',
    error: message,
    errorStatus,
    stale: true,
  };
  return retained;
};

export function useQuotaBatchLoader() {
  const { t } = useTranslation();
  const [batchLoading, setBatchLoading] = useState(false);
  const loadingRef = useRef(false);
  const requestIdRef = useRef(0);

  const loadQuota = useCallback(
    async (targets: QuotaFileEntry[]) => {
      if (loadingRef.current) return;
      if (targets.length === 0) return;
      loadingRef.current = true;
      const requestId = ++requestIdRef.current;
      const cacheGeneration = captureQuotaCacheGeneration();
      setBatchLoading(true);

      try {
        const groups = new Map<QuotaProviderType, QuotaFileEntry[]>();
        targets.forEach((entry) => {
          const group = groups.get(entry.type) ?? [];
          group.push(entry);
          groups.set(entry.type, group);
        });

        await Promise.all(
          Array.from(groups.entries()).map(async ([type, entries]) => {
            const adapter = QUOTA_ADAPTERS[type];
            const setQuota = getQuotaSetter(adapter);

            commitIfQuotaCacheCurrent(cacheGeneration, () => {
              setQuota((prev) => {
                const nextState = { ...prev };
                entries.forEach(({ file }) => {
                  const key = getQuotaCacheKey(file);
                  nextState[key] = buildRefreshingQuotaState(adapter, prev[key]);
                });
                return nextState;
              });
            });

            const results = await Promise.all(
              entries.map(async ({ file }): Promise<BatchFetchResult> => {
                const cacheKey = getQuotaCacheKey(file);
                try {
                  const data = await adapter.fetchQuota(file, t);
                  return { name: file.name, cacheKey, status: 'success', data };
                } catch (err: unknown) {
                  const message = err instanceof Error ? err.message : t('common.unknown_error');
                  return {
                    name: file.name,
                    cacheKey,
                    status: 'error',
                    error: message,
                    errorStatus: getStatusFromError(err),
                  };
                }
              })
            );

            if (requestId !== requestIdRef.current) return;

            const committedStates = new Map<string, QuotaCardState>();
            setQuota((prev) => {
              const nextState = { ...prev };
              results.forEach((result) => {
                commitIfQuotaCacheCurrent(
                  cacheGeneration,
                  () => {
                    nextState[result.cacheKey] =
                      result.status === 'success'
                        ? adapter.buildSuccessState(result.data)
                        : buildFailedQuotaState(
                            adapter,
                            prev[result.cacheKey],
                            result.error || t('common.unknown_error'),
                            result.errorStatus
                          );
                    committedStates.set(result.cacheKey, nextState[result.cacheKey]);
                  },
                  result.name
                );
              });
              return nextState;
            });
            results.forEach((result, index) => {
              const state = committedStates.get(result.cacheKey);
              if (result.status === 'success' && state) {
                void enrichQuotaInBackground(adapter, entries[index].file, result.data, state, t);
              }
            });
          })
        );
      } finally {
        if (requestId === requestIdRef.current) {
          setBatchLoading(false);
          loadingRef.current = false;
        }
      }
    },
    [t]
  );

  return { batchLoading, loadQuota };
}
