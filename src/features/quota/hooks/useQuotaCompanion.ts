/**
 * Shared loader for Quota Companion plugin routes.
 *
 * Loads readings, history, values, announcements, and promotions when the
 * Quota page opens and every 2 minutes thereafter. A 404 from the plugin
 * is treated as unavailable with no error surfaced.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  quotaCompanionApi,
  type CompanionAnnouncementsResponse,
  type CompanionHistoryResponse,
  type CompanionPromotionsResponse,
  type CompanionReadingsResponse,
  type CompanionValuesResponse,
} from '@/services/api/quotaCompanion';
import { useAuthStore } from '@/stores';

export const COMPANION_REFRESH_INTERVAL_MS = 2 * 60 * 1000;

export interface UseQuotaCompanionResult {
  available: boolean;
  loading: boolean;
  readings: CompanionReadingsResponse | null;
  history: CompanionHistoryResponse | null;
  values: CompanionValuesResponse | null;
  announcements: CompanionAnnouncementsResponse | null;
  promotions: CompanionPromotionsResponse | null;
  refresh: () => Promise<void>;
}

export function useQuotaCompanion(enabled = true): UseQuotaCompanionResult {
  const apiBase = useAuthStore((state) => state.apiBase);
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const active = enabled && connectionStatus === 'connected' && Boolean(apiBase);

  const [available, setAvailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [readings, setReadings] = useState<CompanionReadingsResponse | null>(null);
  const [history, setHistory] = useState<CompanionHistoryResponse | null>(null);
  const [values, setValues] = useState<CompanionValuesResponse | null>(null);
  const [announcements, setAnnouncements] = useState<CompanionAnnouncementsResponse | null>(null);
  const [promotions, setPromotions] = useState<CompanionPromotionsResponse | null>(null);

  const requestRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!active) {
      setAvailable(false);
      setLoading(false);
      setReadings(null);
      setHistory(null);
      setValues(null);
      setAnnouncements(null);
      setPromotions(null);
      return;
    }

    const requestId = ++requestRef.current;
    setLoading(true);
    try {
      const [readingsRes, historyRes, valuesRes, announcementsRes, promotionsRes] =
        await Promise.all([
          quotaCompanionApi.readings(apiBase),
          quotaCompanionApi.history(apiBase),
          quotaCompanionApi.values(apiBase),
          quotaCompanionApi.announcements(apiBase),
          quotaCompanionApi.promotions(apiBase),
        ]);

      if (requestId !== requestRef.current) return;

      const pluginAvailable =
        readingsRes.available ||
        historyRes.available ||
        valuesRes.available ||
        announcementsRes.available ||
        promotionsRes.available;

      setAvailable(pluginAvailable);
      if (readingsRes.data) setReadings(readingsRes.data);
      if (historyRes.data) setHistory(historyRes.data);
      if (valuesRes.data) setValues(valuesRes.data);
      if (announcementsRes.data) setAnnouncements(announcementsRes.data);
      if (promotionsRes.data) setPromotions(promotionsRes.data);
    } finally {
      if (requestId === requestRef.current) {
        setLoading(false);
      }
    }
  }, [active, apiBase]);

  useEffect(() => {
    void refresh();
    if (!active) return undefined;
    const timer = window.setInterval(() => {
      void refresh();
    }, COMPANION_REFRESH_INTERVAL_MS);
    return () => {
      requestRef.current += 1;
      window.clearInterval(timer);
    };
  }, [active, refresh]);

  return {
    available,
    loading,
    readings,
    history,
    values,
    announcements,
    promotions,
    refresh,
  };
}
