import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { apiClient } from '../src/services/api/client';
import { buildHistoryPath, quotaCompanionApi } from '../src/services/api/quotaCompanion';
import type { ApiError } from '../src/types';

describe('quotaCompanionApi', () => {
  afterEach(() => {
    // bun:test restores spies when calling mockRestore; each test manages its own spy
  });

  it('builds history query paths safely', () => {
    expect(buildHistoryPath()).toBe('history');
    expect(buildHistoryPath({ authIndex: 'abc/1' })).toBe('history?auth_index=abc%2F1');
    expect(buildHistoryPath({ authIndex: 'idx-1', since: '2026-12-01T00:00:00Z' })).toBe(
      'history?auth_index=idx-1&since=2026-12-01T00%3A00%3A00Z'
    );
  });

  it('uses absolute /v0/management/quota-companion URLs', async () => {
    const spy = spyOn(apiClient, 'get').mockResolvedValue({
      version: 1,
      readings: [],
      stale: false,
      error: '',
    });
    try {
      const result = await quotaCompanionApi.readings('http://127.0.0.1:8317/v8/management');
      expect(spy).toHaveBeenCalledWith('http://127.0.0.1:8317/v0/management/quota-companion/readings');
      expect(result).toEqual({
        available: true,
        data: { version: 1, readings: [], stale: false, error: '' },
        error: null,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('treats HTTP 404 as unavailable with no error', async () => {
    const notFound = new Error('Not Found') as ApiError;
    notFound.status = 404;
    const spy = spyOn(apiClient, 'get').mockRejectedValue(notFound);
    try {
      const result = await quotaCompanionApi.status('http://127.0.0.1:8317');
      expect(result).toEqual({
        available: false,
        data: null,
        error: null,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('surfaces non-404 errors without marking plugin unavailable', async () => {
    const err = new Error('Internal Server Error') as ApiError;
    err.status = 500;
    const spy = spyOn(apiClient, 'get').mockRejectedValue(err);
    try {
      const result = await quotaCompanionApi.values('http://127.0.0.1:8317');
      expect(result).toEqual({
        available: true,
        data: null,
        error: 'Internal Server Error',
      });
    } finally {
      spy.mockRestore();
    }
  });
});
