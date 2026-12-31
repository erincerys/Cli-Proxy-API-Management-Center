/** Local, read-only fixture hub. No upstream API request is forwarded anywhere. */
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { normalizeAccount } from '../src/features/quota/pool/normalize';
import { aggregate, available, compactHistory, HOUR } from '../src/features/quota/pool/model';
import type { QuotaFileEntry } from '../src/features/quota/logic';

const port = Number(process.env.PROX_DEMO_PORT ?? 8318);
const now = Date.now();
const base = `http://127.0.0.1:${port}`;
const entries: QuotaFileEntry[] = Array.from({ length: 9 }, (_, i) => {
  const claude = i < 6,
    j = claude ? i : i - 6;
  const capacity = !claude && j === 2 ? 250 : 100;
  const remaining = claude ? [95, 89, 98, 87, 92, 94][j] : [95, 94, 232][j];
  const reset = now + (claude ? [24, 36, 52, 62, 70, 82][j] : 166) * HOUR;
  const signals = claude
    ? {
        'anthropic-ratelimit-unified-5h-utilization': String(1 - remaining / capacity),
        'anthropic-ratelimit-unified-5h-reset': String((now + (j + 1) * HOUR) / 1000),
        'anthropic-ratelimit-unified-7d-utilization': String((1 - remaining / capacity) / 2),
        'anthropic-ratelimit-unified-7d-reset': String(reset / 1000),
      }
    : {
        'x-codex-primary-used-percent': String(100 * (1 - remaining / capacity)),
        'x-codex-primary-reset-at': String((now + 4 * HOUR) / 1000),
        'x-codex-secondary-used-percent': String(50 * (1 - remaining / capacity)),
        'x-codex-secondary-reset-at': String(reset / 1000),
      };
  return {
    type: claude ? 'claude' : 'codex',
    file: {
      name: `${claude ? 'claude' : 'codex'}-${j + 1}.json`,
      type: claude ? 'claude' : 'codex',
      provider: claude ? 'claude' : 'codex',
      email: `demo-${i + 1}@example.com`,
      authIndex: i + 1,
      auth_index: String(i + 1),
      chatgpt_account_id: `demo-account-${i + 1}`,
      planType: capacity === 250 ? 'pro_max' : 'plus',
      quota: { signals, observed_at: new Date(now - (i + 1) * 60_000).toISOString() },
    },
  };
});
const extraEntries: QuotaFileEntry[] = [
  {
    type: 'claude',
    file: {
      name: 'claude-spent-weekly.json',
      type: 'claude',
      provider: 'claude',
      email: 'spent-weekly@example.com',
      authIndex: 10,
      auth_index: '10',
      chatgpt_account_id: 'demo-spent-weekly',
      planType: 'plus',
      quota: {
        observed_at: new Date(now - 2 * 60_000).toISOString(),
        signals: {
          'anthropic-ratelimit-unified-5h-utilization': '0.20',
          'anthropic-ratelimit-unified-5h-reset': String((now + 2 * HOUR) / 1000),
          'anthropic-ratelimit-unified-7d-utilization': '1.0',
          'anthropic-ratelimit-unified-7d-reset': String((now + 72 * HOUR) / 1000),
        },
      },
    },
  },
  {
    type: 'claude',
    file: {
      name: 'claude-no-weekly.json',
      type: 'claude',
      provider: 'claude',
      email: 'no-weekly@example.com',
      authIndex: 11,
      auth_index: '11',
      chatgpt_account_id: 'demo-no-weekly',
      planType: 'plus',
      quota: {
        observed_at: new Date(now - 4 * 60_000).toISOString(),
        signals: {
          'anthropic-ratelimit-unified-5h-utilization': '0.30',
          'anthropic-ratelimit-unified-5h-reset': String((now + 3 * HOUR) / 1000),
        },
      },
    },
  },
  {
    type: 'claude',
    file: {
      name: 'claude-spent-fable.json',
      type: 'claude',
      provider: 'claude',
      email: 'spent-fable@example.com',
      authIndex: 12,
      auth_index: '12',
      chatgpt_account_id: 'demo-spent-fable',
      planType: 'plus',
      quota: {
        observed_at: new Date(now - 3 * 60_000).toISOString(),
        signals: {
          'anthropic-ratelimit-unified-5h-utilization': '0.15',
          'anthropic-ratelimit-unified-5h-reset': String((now + 4 * HOUR) / 1000),
          'anthropic-ratelimit-unified-7d-utilization': '0.30',
          'anthropic-ratelimit-unified-7d-reset': String((now + 96 * HOUR) / 1000),
          'anthropic-ratelimit-unified-7d_oi-utilization': '1.0',
          'anthropic-ratelimit-unified-7d_oi-reset': String((now + 120 * HOUR) / 1000),
        },
      },
    },
  },
  {
    type: 'antigravity',
    file: {
      name: 'antigravity-demo.json',
      type: 'antigravity',
      provider: 'antigravity',
      email: 'antigravity@example.com',
      authIndex: 13,
      auth_index: '13',
    },
  },
];
entries.push(...extraEntries);
const pools = aggregate(
  entries.map((e) => normalizeAccount(e, undefined, now)!).filter(Boolean),
  now
);
const histories = Object.fromEntries(
  pools.map((pool) => {
    const controls =
      pool.provider === 'claude'
        ? [
            [-72, 580],
            [-48, 480],
            [-36, 445],
            [-30, 410],
            [-30, 510],
            [-20, 450],
            [-20, 590],
            [-6, 577.2],
            [0, 555],
          ]
        : [
            [-72, 450],
            [-66, 220],
            [-66, 450],
            [-60, 215],
            [-60, 450],
            [-50, 195],
            [-32, 190],
            [-32, 240],
            [-24, 210],
            [-24, 420],
            [-10, 350],
            [-9, 445],
            [-6, 437.2],
            [0, 421],
          ];
    const points = Array.from({ length: 72 * 120 + 1 }, (_, i) => {
      const hours = -72 + i / 120;
      let before = controls[0],
        after = controls[controls.length - 1];
      for (const control of controls) {
        if (control[0] <= hours) before = control;
        else {
          after = control;
          break;
        }
      }
      const remaining =
        before[0] === after[0]
          ? before[1]
          : before[1] + ((after[1] - before[1]) * (hours - before[0])) / (after[0] - before[0]);
      return {
        at: now + hours * HOUR,
        remaining,
        capacity: pool.capacity,
        signature: pool.signature,
      };
    });
    return [pool.provider, compactHistory(points, now)];
  })
);
const storageKey = `prox.history.v1.${bytesToHex(sha256(new TextEncoder().encode(`${base}\0prox-demo`)))}`;
const script = `<script>try { localStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(JSON.stringify(histories))}); } catch {} document.documentElement.dataset.proxDemo='true';</script>`;
const html = readFileSync('dist/management.html', 'utf8')
  .replace('<head>', `<head>${script}`)
  .replace(
    '<body>',
    '<body><div style="position:fixed;bottom:8px;right:12px;z-index:99999;background:#16251f;color:#7ee7bd;border:1px solid #24513e;border-radius:6px;padding:6px 10px;font:11px monospace;pointer-events:none">LOCAL DEMO · SYNTHETIC DATA</div>'
  );
const config = {
  server: { host: '127.0.0.1', port },
  management: { 'allow-remote': false, 'disable-auto-update-panel': true },
  observability: { logs: { 'logging-to-file': true, 'request-log': true } },
  access: { 'api-keys': [] },
  routing: { strategy: 'round-robin' },
  providers: {},
  credentials: {},
  oauth: {},
};
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'X-CPA-Version': '8.0.0-prox-demo' } });
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/v1/models') return json({ object: 'list', data: [] });
    if (path === '/' || path === '/management.html')
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    if (request.headers.get('authorization') !== 'Bearer prox-demo')
      return json({ error: 'Use the local fixture key: prox-demo' }, 401);
    if (path === '/v8/management/config') return json(config);
    if (path === '/v8/management/config.yaml')
      return new Response(
        'server:\n  host: 127.0.0.1\n  port: 8318\nmanagement:\n  disable-auto-update-panel: true\n',
        { headers: { 'content-type': 'text/yaml' } }
      );
    if (path === '/v8/management/credentials') return json({ files: entries.map((e) => e.file) });
    if (path === '/v0/management/quota-companion/status')
      return json({
        version: 1,
        plugin_version: '0.1.0-demo',
        sources: {
          antigravity: {
            last_success: new Date(now - 2 * 60_000).toISOString(),
            last_error: '',
            age_seconds: 120,
            stale: false,
          },
          keeper: {
            last_success: new Date(now - 60_000).toISOString(),
            last_error: '',
            age_seconds: 60,
            stale: false,
          },
          announcements: {
            last_success: new Date(now - 5 * 60_000).toISOString(),
            last_error: '',
            age_seconds: 300,
            stale: false,
          },
          promotions: {
            last_success: new Date(now - 60_000).toISOString(),
            last_error: '',
            age_seconds: 60,
            stale: false,
            invalid: [],
          },
        },
      });
    if (path === '/v0/management/quota-companion/readings')
      return json({
        version: 1,
        stale: false,
        error: '',
        readings: [
          {
            provider: 'antigravity',
            auth_index: 'antigravity-demo-1',
            observed_at: new Date(now - 2 * 60_000).toISOString(),
            windows: [
              {
                id: 'gemini-5h',
                label: 'Gemini 5h',
                scope: 'gemini',
                period_hours: 5,
                used_percent: 38,
                resets_at: new Date(now + 2 * HOUR).toISOString(),
              },
              {
                id: 'gemini-weekly',
                label: 'Gemini weekly',
                scope: 'gemini',
                period_hours: 168,
                used_percent: 100,
                resets_at: new Date(now + 42 * HOUR).toISOString(),
              },
              {
                id: '3p-5h',
                label: 'Claude+GPT 5h',
                scope: '3p',
                period_hours: 5,
                used_percent: 14,
                resets_at: new Date(now + 4 * HOUR).toISOString(),
              },
              {
                id: '3p-weekly',
                label: 'Claude+GPT weekly',
                scope: '3p',
                period_hours: 168,
                used_percent: 62,
                resets_at: new Date(now + 96 * HOUR).toISOString(),
              },
            ],
          },
        ],
      });
    if (path === '/v0/management/quota-companion/history')
      return json({
        version: 1,
        stale: false,
        error: '',
        cycles: [
          // Recent 5h window with an idle gap before it
          {
            window: 'five_hour',
            start: new Date(now - 20 * HOUR).toISOString(),
            end: new Date(now - 15 * HOUR).toISOString(),
            peak_percent: 64,
            points: [
              [new Date(now - 20 * HOUR).toISOString(), 8],
              [new Date(now - 18 * HOUR).toISOString(), 42],
              [new Date(now - 16 * HOUR).toISOString(), 64],
            ],
          },
          {
            window: 'five_hour',
            start: new Date(now - 4 * HOUR).toISOString(),
            end: new Date(now + HOUR).toISOString(),
            peak_percent: 87,
            points: [
              [new Date(now - 4 * HOUR).toISOString(), 12],
              [new Date(now - 2 * HOUR).toISOString(), 55],
              [new Date(now - 30 * 60_000).toISOString(), 87],
            ],
          },
          // Spent week with two resets on one account
          {
            window: 'seven_day',
            start: new Date(now - 14 * 24 * HOUR).toISOString(),
            end: new Date(now - 7 * 24 * HOUR).toISOString(),
            peak_percent: 100,
            points: [
              [new Date(now - 14 * 24 * HOUR).toISOString(), 0],
              [new Date(now - 11 * 24 * HOUR).toISOString(), 68],
              [new Date(now - 8 * 24 * HOUR).toISOString(), 100],
            ],
          },
          {
            window: 'seven_day',
            start: new Date(now - 7 * 24 * HOUR).toISOString(),
            end: new Date(now).toISOString(),
            peak_percent: 96,
            points: [
              [new Date(now - 7 * 24 * HOUR).toISOString(), 0],
              [new Date(now - 4 * 24 * HOUR).toISOString(), 52],
              [new Date(now - 2 * 24 * HOUR).toISOString(), 96],
            ],
          },
        ],
      });
    if (path === '/v0/management/quota-companion/values')
      return json({
        version: 1,
        stale: false,
        error: '',
        values: [
          {
            provider: 'claude',
            window: 'seven_day',
            usd_per_point: 0.42,
            sample_points: 68,
            from: new Date(now - 14 * 24 * HOUR).toISOString(),
            to: new Date(now).toISOString(),
          },
          {
            provider: 'codex',
            window: 'seven_day',
            usd_per_point: 0.35,
            sample_points: 54,
            from: new Date(now - 14 * 24 * HOUR).toISOString(),
            to: new Date(now).toISOString(),
          },
          {
            provider: 'antigravity',
            window: 'gemini-weekly',
            usd_per_point: null,
            sample_points: 3,
            from: new Date(now - 2 * 24 * HOUR).toISOString(),
            to: new Date(now).toISOString(),
          },
        ],
      });
    if (path === '/v0/management/quota-companion/announcements')
      return json({
        version: 1,
        stale: false,
        error: '',
        fetched_at: new Date(now - 5 * 60_000).toISOString(),
        announcements: [
          {
            at: new Date(now + 18 * HOUR).toISOString(),
            title: 'Scheduled Codex weekly quota reset',
            url: 'https://codex-resets.com',
          },
        ],
      });
    if (path === '/v0/management/quota-companion/promotions')
      return json({
        version: 1,
        promotions: [
          {
            provider: 'claude',
            multiplier: 1.5,
            start: new Date(now - 6 * HOUR).toISOString(),
            end: new Date(now + 30 * HOUR).toISOString(),
            label: 'Demo 1.5x capacity boost',
          },
        ],
        invalid: [],
      });
    if (path === '/v8/management/requests/api-call' && request.method === 'POST') {
      const operation = (await request.json()) as {
        url: string;
        authIndex: string;
        method: string;
      };
      if (operation.method !== 'GET') return json({ error: 'Demo is read-only' }, 405);
      const i = Number(operation.authIndex) - 1,
        entry = entries[i] ?? entries[0],
        a = normalizeAccount(entry, undefined, now)!;
      const prior = entries
        .slice(0, i)
        .filter((e) => e.type === entry.type)
        .reduce((sum, e) => sum + available(normalizeAccount(e, undefined, now)!, now), 0);
      const demand = ((entry.type === 'claude' ? 3.7 : 2.7) * (Date.now() - now)) / HOUR;
      const used = Math.min(available(a, now), Math.max(0, demand - prior));
      a.windows.forEach((window) => {
        window.remaining = Math.max(0, window.remaining - used);
      });

      let body: unknown = {};
      if (operation.url.includes('usage')) {
        if (entry.type === 'claude')
          body = {
            five_hour: {
              utilization: 100 * (1 - a.windows[0].remaining / a.capacity),
              resets_at: new Date(a.windows[0].resetAt!).toISOString(),
            },
            seven_day: {
              utilization: 100 * (1 - a.windows[1].remaining / a.capacity),
              resets_at: new Date(a.windows[1].resetAt!).toISOString(),
            },
          };
        else
          body = {
            plan_type: a.capacity === 250 ? 'pro_max' : 'plus',
            rate_limit: {
              primary_window: {
                used_percent: 100 * (1 - a.windows[0].remaining / a.capacity),
                reset_at: a.windows[0].resetAt! / 1000,
                limit_window_seconds: 18000,
              },
              secondary_window: {
                used_percent: 100 * (1 - a.windows[1].remaining / a.capacity),
                reset_at: a.windows[1].resetAt! / 1000,
                limit_window_seconds: 604800,
              },
            },
            rate_limit_reset_credits: { available_count: 0 },
          };
      } else if (operation.url.includes('profile'))
        body = { account: { has_claude_pro: true, has_claude_max: false } };
      else if (operation.url.includes('credits') || operation.url.includes('grants')) {
        if (operation.authIndex === '10')
          return json({ status_code: 429, header: {}, body: { error: { type: 'rate_limit_error' } } });
        body = { credits: [], grants: [], available_count: 0 };
      }
      return json({ status_code: 200, header: {}, body });
    }
    if (request.method !== 'GET') return json({ error: 'Local demo: mutations are disabled' }, 405);
    if (path.includes('/logs'))
      return json({
        lines: [
          `[${new Date(now).toISOString()}] [info] prox local fixture hub — synthetic data only`,
        ],
        files: [],
        latest_timestamp: Math.floor(now / 1000),
      });
    if (path.includes('/usage'))
      return json({
        usage: { total_requests: 0, success_count: 0, failure_count: 0, total_tokens: 0, apis: {} },
        failed_requests: 0,
      });
    if (path.includes('/models')) return json({ models: [], data: [] });
    if (path.includes('excluded-models') || path.includes('model-alias')) return json({});
    if (path.includes('/credentials/')) return json({ grants: [], credits: [], remaining: 0 });
    return json({});
  },
});
console.log(
  `\nprox local demo: ${base}/management.html#/quota\nManagement key: prox-demo\nSynthetic history is seeded locally. This hub never forwards requests.\n`
);
const stop = () => {
  server.stop();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
