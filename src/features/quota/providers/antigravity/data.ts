/**
 * Antigravity 额度数据层：不请求 Google 内部端点，只读 Quota Companion 插件的 readings。
 * React-free / SCSS-free。
 */

import { quotaCompanionApi } from '@/services/api/quotaCompanion';
import { useAuthStore } from '@/stores/useAuthStore';
import type { AntigravityQuotaGroup, AntigravityQuotaSubscription, AuthFileItem } from '@/types';
import { isAntigravityFile, isDisabledAuthFile } from '@/utils/quota';
import type { QuotaProviderData } from '../types';
import {
  antigravityGroupsFromReading,
  findAntigravityReading,
  type AntigravityReadingState,
} from './reading';

export type AntigravityQuotaData = {
  groups: AntigravityQuotaGroup[];
  subscription: AntigravityQuotaSubscription | null;
  serverTimeOffsetMs: number | null;
  observedAt?: string;
};

/**
 * Google's internal Antigravity endpoints are never called. The only source is
 * the plugin's reading; without the plugin or a reading the result is empty.
 */
const fetchAntigravityQuota = async (file: AuthFileItem): Promise<AntigravityQuotaData> => {
  const empty = { groups: [], subscription: null, serverTimeOffsetMs: null };
  const { apiBase } = useAuthStore.getState();
  if (!apiBase) return empty;
  const result = await quotaCompanionApi.readings(apiBase);
  if (result.error) throw new Error(result.error);
  const reading = findAntigravityReading(file, result.data?.readings ?? []);
  if (!reading) return empty;
  return {
    ...empty,
    groups: antigravityGroupsFromReading(reading, Date.now()),
    observedAt: reading.observed_at,
  };
};

export const ANTIGRAVITY_CONFIG: QuotaProviderData<AntigravityReadingState, AntigravityQuotaData> =
  {
    type: 'antigravity',
    i18nPrefix: 'antigravity_quota',
    filterFn: (file) => isAntigravityFile(file) && !isDisabledAuthFile(file),
    fetchQuota: fetchAntigravityQuota,
    storeSelector: (state) => state.antigravityQuota,
    storeSetter: 'setAntigravityQuota',
    buildLoadingState: () => ({
      status: 'loading',
      groups: [],
      subscription: null,
      serverTimeOffsetMs: null,
    }),
    buildSuccessState: (data) => ({
      status: 'success',
      groups: data.groups,
      subscription: data.subscription,
      serverTimeOffsetMs: data.serverTimeOffsetMs,
      observedAt: data.observedAt,
    }),
    buildErrorState: (message, status) => ({
      status: 'error',
      groups: [],
      subscription: null,
      serverTimeOffsetMs: null,
      error: message,
      errorStatus: status,
    }),
  };
