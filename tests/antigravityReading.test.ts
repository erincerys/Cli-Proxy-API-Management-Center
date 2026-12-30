import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { TFunction } from 'i18next';
import { ANTIGRAVITY_CONFIG } from '@/features/quota/providers/antigravity/data';
import {
  antigravityGroupsFromReading,
  applyAntigravityReadings,
} from '@/features/quota/providers/antigravity/reading';
import { apiCallApi } from '@/services/api';
import { apiClient } from '@/services/api/client';
import type { CompanionReading } from '@/services/api/quotaCompanion';
import { useAuthStore } from '@/stores/useAuthStore';
import type { ApiError, AuthFileItem } from '@/types';

const t = ((key: string) => key) as unknown as TFunction;
const NOW = Date.parse('2030-01-01T00:00:00Z');
const iso = (hours: number) => new Date(NOW + hours * 3_600_000).toISOString();
const window = (scope: string, hours: number, used: number, reset: number) => ({
  id: `${scope}-${hours}`,
  label: '',
  scope,
  period_hours: hours,
  used_percent: used,
  resets_at: iso(reset),
});
const reading: CompanionReading = {
  provider: 'antigravity',
  auth_index: '13',
  observed_at: iso(-1),
  windows: [
    window('gemini', 5, 38, 2),
    window('gemini', 168, 100, 42),
    window('3p', 5, 14, 4),
    window('3p', 168, 62, 96),
  ],
};
const file = { name: 'antigravity-a.json', provider: 'antigravity', authIndex: 13 } as AuthFileItem;
const summary = (groups: ReturnType<typeof antigravityGroupsFromReading>) =>
  groups.map((g) => [
    g.label,
    g.buckets.map((b) => [b.label, Math.round(b.remainingFraction * 100), b.resetTime]),
  ]);

describe('antigravity plugin reading', () => {
  test('shows both model groups and blocks the five-hour limit of a spent week', () => {
    expect(summary(antigravityGroupsFromReading(reading, NOW))).toEqual([
      [
        'Gemini models',
        [
          ['5-hour limit', 0, iso(42)],
          ['Weekly limit', 0, iso(42)],
        ],
      ],
      [
        'Claude and GPT models',
        [
          ['5-hour limit', 86, iso(4)],
          ['Weekly limit', 38, iso(96)],
        ],
      ],
    ]);
  });

  test('stops blocking once the weekly reset has passed', () => {
    const [gemini] = antigravityGroupsFromReading(reading, NOW + 43 * 3_600_000);
    expect(gemini.buckets[0].remainingFraction).toBeCloseTo(0.62);
  });

  test('fills only the matching account and keeps the cache when unchanged', () => {
    const other = { name: 'antigravity-b.json', authIndex: 14 } as AuthFileItem;
    const first = applyAntigravityReadings({}, [file, other], [reading], NOW);
    expect(Object.values(first)).toMatchObject([
      { status: 'success', observedAt: reading.observed_at },
    ]);
    expect(applyAntigravityReadings(first, [file, other], [reading], NOW)).toBe(first);
  });
});

describe('antigravity refresh through the plugin', () => {
  const restores: Array<() => void> = [];
  afterEach(() => {
    restores.splice(0).forEach((restore) => restore());
  });
  const spies = () => {
    // Not setState: the persisted store needs a browser's localStorage.
    const state = { ...useAuthStore.getState(), apiBase: 'http://127.0.0.1:8317' };
    const auth = spyOn(useAuthStore, 'getState').mockReturnValue(state);
    const get = spyOn(apiClient, 'get');
    const request = spyOn(apiCallApi, 'request').mockRejectedValue(new Error('unexpected'));
    const fetchSpy = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected'));
    restores.push(
      () => auth.mockRestore(),
      () => get.mockRestore(),
      () => request.mockRestore(),
      () => fetchSpy.mockRestore()
    );
    return { get, request, fetchSpy };
  };

  test('asks only the plugin readings route', async () => {
    const { get, request, fetchSpy } = spies();
    get.mockResolvedValue({ version: 1, readings: [reading], stale: false, error: '' });

    const data = await ANTIGRAVITY_CONFIG.fetchQuota(file, t);

    expect(get.mock.calls).toEqual([
      ['http://127.0.0.1:8317/v0/management/quota-companion/readings'],
    ]);
    expect(request).toHaveBeenCalledTimes(0);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(ANTIGRAVITY_CONFIG.buildSuccessState(data)).toMatchObject({
      observedAt: reading.observed_at,
      groups: [{ id: 'gemini' }, { id: '3p' }],
    });
  });

  test('is empty without the plugin and fails on other errors', async () => {
    const { get } = spies();
    get.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }) as ApiError);
    expect((await ANTIGRAVITY_CONFIG.fetchQuota(file, t)).groups).toEqual([]);
    get.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 500 }) as ApiError);
    await expect(ANTIGRAVITY_CONFIG.fetchQuota(file, t)).rejects.toThrow('boom');
  });
});
