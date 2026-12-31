/**
 * Typed client for the Quota Companion plugin routes under
 * /v0/management/quota-companion/.
 *
 * A missing plugin (HTTP 404) is a normal state: callers receive
 * { available: false } with no error thrown or displayed.
 */

import { normalizeApiBase } from '@/utils/connection';
import type { ApiError } from '@/types';
import { apiClient } from './client';

export const QUOTA_COMPANION_PREFIX = '/v0/management/quota-companion';

export interface CompanionSourceStatus {
  last_success: string;
  last_error: string;
  age_seconds: number | null;
  stale: boolean;
  invalid?: CompanionInvalidPromotion[];
}

export interface CompanionInvalidPromotion {
  index: number;
  reason: string;
}

export interface CompanionStatusResponse {
  version: number;
  plugin_version: string;
  sources: {
    antigravity?: CompanionSourceStatus;
    keeper?: CompanionSourceStatus;
    announcements?: CompanionSourceStatus;
    promotions?: CompanionSourceStatus;
  };
  config_errors?: string[];
}

export interface CompanionWindow {
  id: string;
  label: string;
  scope: string;
  period_hours: number;
  used_percent: number;
  resets_at: string;
}

export interface CompanionReading {
  provider: string;
  auth_index: string;
  observed_at: string;
  windows: CompanionWindow[];
  signals?: Record<string, string>;
}

export interface CompanionReadingsResponse {
  version: number;
  readings: CompanionReading[];
  stale: boolean;
  error: string;
}

export type CompanionHistoryPoint = [string, number];

export interface CompanionHistoryCycle {
  window: string;
  start: string;
  end: string;
  peak_percent: number;
  points: CompanionHistoryPoint[];
}

export interface CompanionHistoryResponse {
  version: number;
  cycles: CompanionHistoryCycle[];
  stale: boolean;
  error: string;
}

export interface CompanionValueEntry {
  provider: string;
  window: string;
  usd_per_point: number | null;
  sample_points: number;
  from: string;
  to: string;
}

export interface CompanionValuesResponse {
  version: number;
  values: CompanionValueEntry[];
  stale: boolean;
  error: string;
}

export interface CompanionAnnouncement {
  at: string;
  title: string;
  url: string;
}

export interface CompanionAnnouncementsResponse {
  version: number;
  announcements: CompanionAnnouncement[];
  fetched_at: string;
  stale: boolean;
  error: string;
}

export interface CompanionPromotion {
  provider: string;
  multiplier: number;
  start: string;
  end: string;
  label: string;
}

export interface CompanionPromotionsResponse {
  version: number;
  promotions: CompanionPromotion[];
  invalid?: CompanionInvalidPromotion[];
}

export interface CompanionResult<T> {
  available: boolean;
  data: T | null;
  error: string | null;
}

export interface CompanionSnapshot {
  available: boolean;
  readings: CompanionReadingsResponse | null;
  history: CompanionHistoryResponse | null;
  values: CompanionValuesResponse | null;
  announcements: CompanionAnnouncementsResponse | null;
  promotions: CompanionPromotionsResponse | null;
}

function companionUrl(apiBase: string, path: string): string {
  const base = normalizeApiBase(apiBase);
  return `${base}${QUOTA_COMPANION_PREFIX}/${path}`;
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as ApiError).status === 404;
}

async function fetchCompanion<T>(apiBase: string, path: string): Promise<CompanionResult<T>> {
  try {
    const data = await apiClient.get<T>(companionUrl(apiBase, path));
    return { available: true, data, error: null };
  } catch (err: unknown) {
    if (isNotFoundError(err)) {
      return { available: false, data: null, error: null };
    }
    const message = err instanceof Error ? err.message : 'Quota Companion request failed';
    return { available: true, data: null, error: message };
  }
}

export function buildHistoryPath(params?: { authIndex?: string; since?: string }): string {
  const search = new URLSearchParams();
  if (params?.authIndex) search.set('auth_index', params.authIndex);
  if (params?.since) search.set('since', params.since);
  const query = search.toString();
  return query ? `history?${query}` : 'history';
}

export const quotaCompanionApi = {
  status: (apiBase: string) => fetchCompanion<CompanionStatusResponse>(apiBase, 'status'),
  readings: (apiBase: string) => fetchCompanion<CompanionReadingsResponse>(apiBase, 'readings'),
  history: (apiBase: string, params?: { authIndex?: string; since?: string }) =>
    fetchCompanion<CompanionHistoryResponse>(apiBase, buildHistoryPath(params)),
  values: (apiBase: string) => fetchCompanion<CompanionValuesResponse>(apiBase, 'values'),
  announcements: (apiBase: string) =>
    fetchCompanion<CompanionAnnouncementsResponse>(apiBase, 'announcements'),
  promotions: (apiBase: string) =>
    fetchCompanion<CompanionPromotionsResponse>(apiBase, 'promotions'),
};
