import { describe, expect, test } from 'bun:test';
import { bankedKind, buildProviderSummaries } from '@/features/quota/accounts/summaryModel';
import type { QuotaFileEntry } from '@/features/quota/logic';
import { describeReset, grantsClearing } from '@/features/quota/providers/claude/resetEffects';
import type { AnthropicResetGrant } from '@/services/api/claudeResetGrants';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';

const NOW = new Date(2026, 7, 2, 12).getTime();
const grant = (id: string, overrides: Partial<AnthropicResetGrant> = {}): AnthropicResetGrant => ({
  id,
  label: id,
  resetsTotal: 2,
  resetsLeft: 2,
  startsAt: null,
  endsAt: new Date(NOW + DAY_MS).toISOString(),
  clears: ['five_hour'],
  paused: false,
  usableNow: true,
  useRequiresLimit: true,
  percentUsed: {},
  ...overrides,
});

describe('reset effects', () => {
  test('only unspent, unexpired grants badge a window', () => {
    const grants = [
      grant('spent', { resetsLeft: 0 }),
      grant('old', { endsAt: new Date(NOW - 1).toISOString() }),
      grant('weekly', { clears: ['seven_day'] }),
      grant('live'),
    ];
    expect(grantsClearing(grants, 'five_hour', NOW).map((g) => g.id)).toEqual(['live']);
  });

  test('names what clears, what stays limited and what is left', () => {
    const windows = [
      { id: 'five-hour', label: '5h', usedPercent: 100, resetAtMs: NOW + HOUR_MS },
      { id: 'seven-day', label: 'weekly', usedPercent: 100, resetAtMs: NOW + DAY_MS },
      { id: 'seven-day-opus', label: 'opus', usedPercent: 40, resetAtMs: NOW + DAY_MS },
    ];
    const effects = describeReset([grant('a'), grant('b')], 'a', windows, NOW);
    expect(effects.clears).toEqual(['five_hour']);
    expect(effects.staysLimited.map((w) => w.id)).toEqual(['seven-day']);
    expect([effects.leftInGrant, effects.leftTotal]).toEqual([1, 3]);
    expect(describeReset([], 'gone', windows, NOW).clears).toBeNull();
  });
});

test('groups banked resets and remaining quota per provider', () => {
  expect(bankedKind(['five_hour'])).toBe('five_hour');
  expect(bankedKind(['seven_day'])).toBe('weekly');
  expect(bankedKind(['seven_day_overage_included'])).toBe('fable');
  expect(bankedKind(['five_hour', 'seven_day'])).toBe('full');
  expect(bankedKind([])).toBeNull();

  const entries = ['a', 'b'].map((name) => ({ file: { name }, type: 'claude' }) as QuotaFileEntry);
  const [summary] = buildProviderSummaries(
    entries,
    (entry) =>
      entry.file.name === 'a'
        ? {
            status: 'success',
            windows: [
              { id: 'five-hour', usedPercent: 10, resetAtMs: NOW + HOUR_MS },
              { id: 'seven-day', usedPercent: 60, resetAtMs: NOW + DAY_MS },
            ],
          }
        : undefined,
    (entry) => (entry.file.name === 'a' ? [grant('g')] : []),
    NOW
  );
  expect(summary.accounts.map((account) => account.remaining)).toEqual([40, null]);
  expect(summary.remaining).toBe(40);
  expect(summary.soonestResetMs).toBe(NOW + HOUR_MS);
  expect(summary.banked.five_hour).toEqual({ count: 2, soonestExpiryMs: NOW + DAY_MS });
});
