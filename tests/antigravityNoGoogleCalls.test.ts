import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { TFunction } from 'i18next';
import { ANTIGRAVITY_CONFIG } from '@/features/quota/providers/antigravity/data';
import { apiCallApi } from '@/services/api';
import type { AuthFileItem } from '@/types';

const t = ((key: string) => key) as unknown as TFunction;

describe('antigravity manual refresh', () => {
  const restores: Array<() => void> = [];
  afterEach(() => {
    restores.splice(0).forEach((restore) => restore());
  });

  test('returns an empty reading without any request', async () => {
    const request = spyOn(apiCallApi, 'request').mockRejectedValue(new Error('unexpected'));
    const fetchSpy = spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected'));
    restores.push(
      () => request.mockRestore(),
      () => fetchSpy.mockRestore()
    );
    const file = {
      name: 'antigravity-a.json',
      provider: 'antigravity',
      authIndex: '1',
      project_id: 'project',
    } as AuthFileItem;

    expect(await ANTIGRAVITY_CONFIG.fetchQuota(file, t)).toEqual({
      groups: [],
      subscription: null,
      serverTimeOffsetMs: null,
    });
    expect(request).toHaveBeenCalledTimes(0);
    expect(fetchSpy).toHaveBeenCalledTimes(0);
  });
});
