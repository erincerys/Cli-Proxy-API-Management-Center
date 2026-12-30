import { describe, expect, test } from 'bun:test';
import { sortQuotaEntries, type QuotaFileEntry } from '@/features/quota/logic';
import { formatExactExpiry, nextRecoveryMs } from '@/features/quota/resetSchedule';
import { DAY_MS, HOUR_MS } from '@/utils/time/durations';

const NOW = new Date(2026, 7, 2, 12).getTime();
const window = (id: string, usedPercent: number | null, inMs: number | null) => ({
  id,
  usedPercent,
  resetAtMs: inMs === null ? null : NOW + inMs,
});
const claude = (...windows: ReturnType<typeof window>[]) => ({ status: 'success', windows });
const next = (quota: unknown) => nextRecoveryMs('claude', quota, NOW);

describe('effective recovery', () => {
  test('a spent weekly counts by its weekly reset, not the next 5h reset', () => {
    const quota = claude(window('five-hour', 20, HOUR_MS), window('seven-day', 100, 3 * DAY_MS));
    expect(next(quota)).toBe(NOW + 3 * DAY_MS);
  });

  test('with both spent the later reset decides', () => {
    const quota = claude(window('five-hour', 100, HOUR_MS), window('seven-day', 100, DAY_MS));
    expect(next(quota)).toBe(NOW + DAY_MS);
  });

  test('a spent model-scoped weekly does not block the account', () => {
    const quota = claude(window('five-hour', 20, HOUR_MS), window('seven-day-fable', 100, DAY_MS));
    expect(next(quota)).toBe(NOW + HOUR_MS);
  });

  test('an untouched window is not preferred over a used one', () => {
    const quota = claude(window('five-hour', 0, HOUR_MS), window('seven-day', 40, DAY_MS));
    expect(next(quota)).toBe(NOW + DAY_MS);
  });

  test('a spent weekly with no reset time is unknown', () => {
    const quota = claude(window('five-hour', 20, HOUR_MS), window('seven-day', 100, null));
    expect(next(quota)).toBeNull();
  });

  test('banked-credit expiry is not a recovery', () => {
    const quota = {
      status: 'success',
      windows: [window('weekly', 100, 5 * DAY_MS)],
      rateLimitResetCredits: [
        { id: 'a', status: 'available', expiresAt: new Date(NOW + HOUR_MS).toISOString() },
      ],
    };
    expect(nextRecoveryMs('codex', quota, NOW)).toBe(NOW + 5 * DAY_MS);
  });

  test('independent groups recover separately', () => {
    const quota = {
      status: 'success',
      groups: [
        { id: 'gemini', buckets: [{ id: 'g', remainingFraction: 0, resetAtMs: NOW + 2 * DAY_MS }] },
        { id: '3p', buckets: [{ id: 'p', remainingFraction: 0.5, resetAtMs: NOW + HOUR_MS }] },
      ],
    };
    expect(nextRecoveryMs('antigravity', quota, NOW)).toBe(NOW + HOUR_MS);
  });
});

test('unknown resets go last and ties break by account name', () => {
  const entries = ['d', 'c', 'b', 'a'].map(
    (name) => ({ file: { name }, type: 'claude' }) as QuotaFileEntry
  );
  const times: Record<string, number> = { d: 5, c: 9, b: 5 };
  const sorted = sortQuotaEntries(entries, 'soonest', (entry) => times[entry.file.name] ?? null);
  expect(sorted.map((entry) => entry.file.name)).toEqual(['b', 'd', 'c', 'a']);
  expect(sortQuotaEntries(entries, 'soonest', () => null).map((entry) => entry.file.name)).toEqual([
    'a',
    'b',
    'c',
    'd',
  ]);
});

test('expiry is exact local time plus countdown', () => {
  const at = new Date(2027, 0, 4, 22, 24).getTime();
  expect(formatExactExpiry(at, at - 12 * DAY_MS, 'en')).toBe('Mon, Jan 4, 22:24, in 12d');
});
