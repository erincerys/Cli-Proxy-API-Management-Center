import { beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '@/i18n';
import { classifyQuotaFiles, type QuotaFileEntry } from '@/features/quota/logic';
import * as batchLoader from '@/features/quota/hooks/useQuotaBatchLoader';
import { useQuotaActions } from '@/features/quota/hooks/useQuotaActions';
import { normalizeAccount, resolveQuotaReading } from '@/features/quota/pool/normalize';
import { QUOTA_ADAPTERS, type QuotaCardState } from '@/features/quota/providers';
import { apiCallApi, authFilesApi } from '@/services/api';
import { readPassiveQuotaWindows } from '@/services/api/quotaSignals';
import { useQuotaStore } from '@/stores/useQuotaStore';
import type { AuthFileItem, ClaudeQuotaState, CodexQuotaState } from '@/types';
import { getQuotaCacheKey } from '@/utils/quota/identity';

// Bun resolves CSS Modules to path strings; echo class names so the card can render.
for (const name of ['QuotaCard', 'QuotaBody']) {
  mock.module(
    join(import.meta.dir, `../src/features/quota/components/${name}.module.scss`),
    () => ({
      default: new Proxy(
        {},
        {
          get: (_, key) => (typeof key === 'string' ? key : undefined),
          has: () => true,
          getOwnPropertyDescriptor: (_, key) => ({ configurable: true, value: key }),
        }
      ),
    })
  );
}
const { QuotaCard } = await import('@/features/quota/components/QuotaCard');

beforeAll(async () => {
  await i18n.changeLanguage('en');
});

/** Capture a hook's callbacks; they stay callable after the static render. */
function captureHook<T>(useHook: () => T): T {
  let result: T | undefined;
  function Harness() {
    result = useHook();
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return result as T;
}

const kimi = (name: string, extra: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name,
  provider: 'kimi',
  type: 'kimi',
  authIndex: name,
  ...extra,
});

const okUsage = () => ({
  statusCode: 200,
  hasStatusCode: true,
  header: {},
  bodyText: '',
  body: { usage: { used: 1, limit: 10 } },
});

describe('quota auto-refresh', () => {
  test('10 timer ticks reload the file list 10 times and never call a provider', () => {
    const originalWindow = globalThis.window;
    const timers: { run: () => void; ms: number }[] = [];
    let cleared = 0;
    globalThis.window = {
      setInterval: (run: () => void, ms: number) => timers.push({ run, ms }),
      clearInterval: () => {
        cleared += 1;
      },
    } as unknown as Window & typeof globalThis;
    const provider = spyOn(apiCallApi, 'request');
    const calls: unknown[] = [];
    try {
      const stop = batchLoader.startQuotaAutoRefresh(async (options) => {
        calls.push(options);
      });
      expect(timers.map((timer) => timer.ms)).toEqual([30_000]);
      expect(calls).toHaveLength(0);
      for (let tick = 0; tick < 10; tick += 1) timers[0].run();
      expect(calls).toEqual(Array.from({ length: 10 }, () => ({ background: true })));
      expect(provider).toHaveBeenCalledTimes(0);
      stop();
      expect(cleared).toBe(1);
    } finally {
      provider.mockRestore();
      globalThis.window = originalWindow;
    }
  });

  test('the page calls providers only from an explicit refresh', () => {
    const page = readFileSync('src/features/quota/QuotaPage.tsx', 'utf8');
    expect(page).toContain('return startQuotaAutoRefresh(loadFiles);');
    // The single remaining call is the refresh-all handoff.
    expect(page.match(/refreshPools\(\)/g)).toHaveLength(1);
    expect(page).not.toContain('useDevinQuotaAutoLoad');
    expect(page).toContain('if (!options?.background) setLoading(true);');
  });

  test('one manual refresh calls the provider once per enabled account', async () => {
    const provider = spyOn(apiCallApi, 'request').mockImplementation(async () => okUsage());
    // Kimi reads the credential's domain from the management API before calling the provider.
    const download = spyOn(authFilesApi, 'downloadText').mockResolvedValue('{}');
    useQuotaStore.getState().clearQuotaCache();
    try {
      const entries = classifyQuotaFiles([
        kimi('a.json'),
        kimi('b.json'),
        kimi('off.json', { disabled: true }),
      ]);
      await captureHook(batchLoader.useQuotaBatchLoader).loadQuota(entries);
      expect(provider).toHaveBeenCalledTimes(2);
    } finally {
      provider.mockRestore();
      download.mockRestore();
      useQuotaStore.getState().clearQuotaCache();
    }
  });
});

const NOW = Date.now();
const HOUR = 3_600_000;
// Half-hour offsets: the card's clock is frozen slightly before NOW.
const OLDER = NOW - 3.5 * HOUR;
const NEWER = NOW - 1.5 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

const claudeSignals = {
  'anthropic-ratelimit-unified-5h-utilization': '0.2',
  'anthropic-ratelimit-unified-7d-utilization': '0.3',
  'anthropic-ratelimit-unified-7d_oi-utilization': '0.45',
  'anthropic-ratelimit-unified-7d_oi-reset': String(Math.floor((NOW + HOUR) / 1000)),
};
const codexSignals = { 'x-codex-primary-used-percent': '20' };

const entry = (
  type: 'claude' | 'codex',
  signals?: Record<string, string>,
  observedAt?: string | number
): QuotaFileEntry => ({
  type,
  file: {
    name: `${type}.json`,
    provider: type,
    type,
    authIndex: type,
    ...(signals ? { quota: { signals, observed_at: observedAt } } : {}),
  },
});

const window = (id: string, usedPercent: number) => ({
  id,
  label: id,
  usedPercent,
  resetLabel: '-',
  resetAtMs: null,
});

const claudeFetched = (observedAt: number): ClaudeQuotaState => ({
  status: 'success',
  observedAt: iso(observedAt),
  windows: [window('five-hour', 60), window('seven-day', 50), window('seven-day-opus', 70)],
});

const codexFetched = (observedAt: number): CodexQuotaState => ({
  status: 'success',
  observedAt: iso(observedAt),
  windows: [window('five-hour', 60), window('code-review-weekly', 70)],
});

const used = (target: QuotaFileEntry, quota: QuotaCardState) =>
  Object.fromEntries(resolveQuotaReading(target, quota).windows.map((w) => [w.id, w.usedPercent]));

const pooled = (target: QuotaFileEntry, quota?: QuotaCardState) =>
  Object.fromEntries(normalizeAccount(target, quota, NOW)!.windows.map((w) => [w.id, w.remaining]));

describe('passive quota signals', () => {
  test('reads the Claude Fable weekly window', () => {
    expect(readPassiveQuotaWindows({ signals: claudeSignals }, 'claude')).toContainEqual({
      id: 'seven-day-fable',
      labelKey: 'claude_quota.seven_day_fable',
      usedPercent: 45,
      resetAtMs: Math.floor((NOW + HOUR) / 1000) * 1000,
      periodHours: 168,
    });
  });

  test('takes the Codex window length from the minutes header', () => {
    const windows = readPassiveQuotaWindows(
      { signals: { ...codexSignals, 'x-codex-primary-window-minutes': '10080' } },
      'codex'
    );
    expect(windows).toMatchObject([
      { id: 'weekly', labelKey: 'codex_quota.secondary_window', periodHours: 168 },
    ]);
  });

  test('falls back to 5h and 168h when the minutes header is missing or invalid', () => {
    const windows = readPassiveQuotaWindows(
      {
        signals: {
          ...codexSignals,
          'x-codex-primary-window-minutes': '0',
          'x-codex-secondary-used-percent': '30',
          'x-codex-secondary-window-minutes': 'nope',
        },
      },
      'codex'
    );
    expect(windows).toMatchObject([
      { id: 'five-hour', periodHours: 5 },
      { id: 'weekly', periodHours: 168 },
    ]);
  });

  test.each([
    ['declared primary beats fallback secondary', '10080', undefined, 20],
    ['declared secondary beats fallback primary', undefined, '300', 30],
    ['primary wins between declared lengths', '43200', '43200', 20],
  ])('keeps one Codex window per id: %s', (_, primary, secondary, expected) => {
    const windows = readPassiveQuotaWindows(
      {
        signals: {
          ...codexSignals,
          'x-codex-secondary-used-percent': '30',
          ...(primary ? { 'x-codex-primary-window-minutes': primary } : {}),
          ...(secondary ? { 'x-codex-secondary-window-minutes': secondary } : {}),
        },
      },
      'codex'
    );
    expect(windows.map((w) => w.usedPercent)).toEqual([expected]);
  });
});

describe('newer quota reading wins', () => {
  test('a newer stored Claude reading updates matching windows and adds Fable', () => {
    const target = entry('claude', claudeSignals, iso(NEWER));
    expect(used(target, claudeFetched(OLDER))).toEqual({
      'five-hour': 20,
      'seven-day': 30,
      'seven-day-opus': 70,
      'seven-day-fable': 45,
    });
    // Fable is shown on the card but never drags down the pool.
    expect(pooled(target, claudeFetched(OLDER))).toEqual({ 'five-hour': 80, 'seven-day': 70 });
  });

  test('a newer fetched Claude reading wins over the stored one', () => {
    const target = entry('claude', claudeSignals, OLDER);
    expect(used(target, claudeFetched(NEWER))).toEqual({
      'five-hour': 60,
      'seven-day': 50,
      'seven-day-opus': 70,
    });
    expect(pooled(target, claudeFetched(NEWER))).toEqual({ 'five-hour': 40, 'seven-day': 50 });
  });

  test('orders Codex readings by the fetch stamp', () => {
    expect(used(entry('codex', codexSignals, NEWER), codexFetched(OLDER))).toEqual({
      'five-hour': 20,
      'code-review-weekly': 70,
    });
    expect(pooled(entry('codex', codexSignals, OLDER), codexFetched(NEWER))).toEqual({
      'five-hour': 40,
    });
  });

  test('an undated stored reading does not displace a fetched one', () => {
    expect(pooled(entry('codex', codexSignals), codexFetched(OLDER))).toEqual({ 'five-hour': 40 });
  });

  test('a Codex fetch stamps observedAt', async () => {
    const provider = spyOn(apiCallApi, 'request').mockImplementation(async () => ({
      ...okUsage(),
      body: { rate_limit: { primary_window: { used_percent: 10 } } },
    }));
    try {
      const adapter = QUOTA_ADAPTERS.codex;
      const before = Date.now();
      const state = adapter.buildSuccessState(
        await adapter.fetchQuota(entry('codex').file, i18n.t)
      ) as CodexQuotaState;
      expect(Date.parse(state.observedAt!)).toBeGreaterThanOrEqual(before);
    } finally {
      provider.mockRestore();
    }
  });
});

describe('failed manual refresh', () => {
  const key = getQuotaCacheKey(entry('codex').file);

  const failAfterSuccess = async (run: (target: QuotaFileEntry) => Promise<void>) => {
    const target = entry('codex', codexSignals, OLDER);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider = spyOn(apiCallApi, 'request').mockImplementation(async () => {
      await gate;
      return { ...okUsage(), statusCode: 429 };
    });
    useQuotaStore.getState().clearQuotaCache();
    useQuotaStore.getState().setCodexQuota({ [key]: codexFetched(NEWER) });
    try {
      const pending = run(target);
      const inFlight = useQuotaStore.getState().codexQuota[key];
      expect(inFlight.status).toBe('loading');
      expect(inFlight.windows).toEqual(codexFetched(NEWER).windows);
      release();
      await pending;
      const failed = useQuotaStore.getState().codexQuota[key];
      expect(failed).toMatchObject({ status: 'error', errorStatus: 429, stale: true });
      expect(failed.error).toBeTruthy();
      expect(failed.windows).toEqual(codexFetched(NEWER).windows);
      expect(failed.observedAt).toBe(iso(NEWER));
      expect(pooled(target, failed)).toEqual({ 'five-hour': 40 });
      // A later stored reading still takes over.
      expect(pooled(entry('codex', codexSignals, NOW), failed)).toEqual({ 'five-hour': 80 });
    } finally {
      provider.mockRestore();
      useQuotaStore.getState().clearQuotaCache();
    }
  };

  test('header refresh keeps the previous numbers', async () => {
    await failAfterSuccess((target) =>
      captureHook(batchLoader.useQuotaBatchLoader).loadQuota([target])
    );
  });

  test('card refresh keeps the previous numbers', async () => {
    await failAfterSuccess((target) =>
      captureHook(() => useQuotaActions(false)).refreshQuota(target.file, QUOTA_ADAPTERS.codex)
    );
  });

  test('a first read that fails has no numbers to keep', () => {
    const failed = batchLoader.buildFailedQuotaState(
      QUOTA_ADAPTERS.codex,
      QUOTA_ADAPTERS.codex.buildLoadingState(),
      'nope'
    );
    expect(failed).toMatchObject({ status: 'error', windows: [] });
    expect('stale' in failed).toBe(false);
  });

  test.each([
    ['devin', { windows: [{ id: 'daily', remainingPercent: 30, periodHours: 24 }] }, 'daily'],
    ['kimi', { rows: [{ id: 'row', used: 7, limit: 10 }] }, 'row'],
    ['xai', { billing: { periodType: 'weekly', usagePercent: 70 } }, 'weekly'],
    ['meta', { data: { windows: [{ id: 'weekly', usedPercent: 70 }] } }, 'weekly'],
    ['antigravity', { groups: [{ buckets: [{ remainingFraction: 0.3 }] }] }, 'bucket-0'],
    ['plugin', { groups: [{ buckets: [{ remainingFraction: 0.3 }] }] }, 'bucket-0'],
  ] as const)('the pool still counts retained %s numbers', (type, data, id) => {
    const retained = { ...data, status: 'error', stale: true } as unknown as QuotaCardState;
    const account = normalizeAccount({ type, file: { name: `${type}.json` } }, retained, NOW)!;
    expect(account.windows.map((w) => w.id)).toEqual([id]);
    expect(account.windows[0].remaining).toBeCloseTo(30);
  });
});

describe('quota card', () => {
  const render = (target: QuotaFileEntry, quota?: QuotaCardState) =>
    renderToStaticMarkup(
      createElement(QuotaCard, {
        entry: target,
        quota,
        resolvedTheme: 'light',
        canRefresh: true,
        resetting: false,
        onRefresh: () => {},
        onReset: () => {},
      })
    );

  test('shows stored numbers and their age before any manual refresh', () => {
    const markup = render(entry('claude', claudeSignals, iso(NEWER)));
    expect(markup).toContain('80%');
    expect(markup).toContain('55%');
    expect(markup).toContain('1 hour ago');
    expect(markup).toContain('Refresh quota');
    expect(markup).not.toContain('not read yet');
  });

  test('keeps numbers beside the error after a failed refresh', () => {
    const markup = render(entry('codex'), {
      ...codexFetched(OLDER),
      status: 'error',
      stale: true,
      error: 'upstream broke',
    });
    expect(markup).toContain('40%');
    expect(markup).toContain('upstream broke');
    expect(markup).toContain('3 hours ago');
  });

  test('keeps numbers visible while refreshing', () => {
    const markup = render(entry('codex'), { ...codexFetched(OLDER), status: 'loading' });
    expect(markup).toContain('40%');
    expect(markup).not.toContain('skeleton');
  });

  test('says a card with no reading has not been read', () => {
    for (const type of ['claude', 'codex'] as const) {
      expect(render(entry(type))).toContain('not read yet, press refresh');
    }
    const devin = render({ type: 'devin', file: { name: 'devin.json' } });
    expect(devin).toContain('not read yet, press refresh');
    expect(devin).not.toContain('<time');
  });

  test('dates a Devin card from observedAtMs', () => {
    const markup = render(
      { type: 'devin', file: { name: 'devin.json' } },
      {
        status: 'success',
        windows: [{ id: 'daily', remainingPercent: 30, resetAtMs: null, periodHours: 24 }],
        observedAtMs: OLDER,
        plan: null,
        planStartMs: null,
        planEndMs: null,
      }
    );
    expect(markup).toContain('3 hours ago');
  });
});
