import { describe, expect, test } from 'bun:test';
import type { TFunction } from 'i18next';
import { getAuthFileIcon, getTypeLabel } from '@/features/authFiles/constants';
import { resolvePluginDisplayProvider, type QuotaFileEntry } from '@/features/quota/logic';
import {
  applyAntigravityReadings,
  findAntigravityReading,
} from '@/features/quota/providers/antigravity/reading';
import type { CompanionReading } from '@/services/api/quotaCompanion';
import type { AuthFileItem } from '@/types';

const t = ((key: string) => key) as TFunction;

const agReading = (authIndex: string): CompanionReading => ({
  provider: 'antigravity',
  auth_index: authIndex,
  observed_at: '2026-12-31T15:00:00Z',
  windows: [
    {
      id: 'gemini-5h',
      label: '5-hour',
      scope: 'gemini',
      period_hours: 5,
      used_percent: 20,
      resets_at: '2026-12-31T18:00:00Z',
    },
    {
      id: 'gemini-weekly',
      label: 'Weekly',
      scope: 'gemini',
      period_hours: 168,
      used_percent: 40,
      resets_at: '2027-01-05T00:00:00Z',
    },
  ],
});

describe('Antigravity unindexed reading fallback', () => {
  const fileA: AuthFileItem = {
    name: 'antigravity-a.json',
    type: 'antigravity',
    auth_index: 'idx-a',
  };
  const fileB: AuthFileItem = {
    name: 'antigravity-b.json',
    type: 'antigravity',
    auth_index: 'idx-b',
  };

  test('matches unindexed reading when only one Antigravity account exists', () => {
    const unindexed = agReading('');
    expect(findAntigravityReading(fileA, [unindexed], true)).toBe(unindexed);
    const next = applyAntigravityReadings({}, [fileA], [unindexed], Date.parse('2026-12-31T15:05:00Z'));
    const entry = Object.values(next)[0];
    expect(entry?.status).toBe('success');
    expect(entry?.groups.length).toBe(1);
  });

  test('refuses unindexed fallback when multiple Antigravity accounts exist', () => {
    const unindexed = agReading('');
    const next = applyAntigravityReadings(
      {},
      [fileA, fileB],
      [unindexed],
      Date.parse('2026-12-31T15:05:00Z')
    );
    expect(Object.keys(next)).toEqual([]);
  });

  test('prefers exact auth_index match over unindexed reading', () => {
    const exact = agReading('idx-a');
    const unindexed = agReading('');
    expect(findAntigravityReading(fileA, [unindexed, exact], true)).toBe(exact);
  });
});

describe('OpenCode Go label, icon, and single-plugin resolution', () => {
  test('returns OpenCode Go label and dark/light icons', () => {
    expect(getTypeLabel(t, 'opencode-go')).toBe('OpenCode Go');
    expect(getTypeLabel(t, 'opencode')).toBe('OpenCode');
    expect(getAuthFileIcon('opencode-go', 'dark')).toBeTruthy();
    expect(getAuthFileIcon('opencode-go', 'light')).toBeTruthy();
    expect(getAuthFileIcon('opencode-go', 'dark')).not.toBe(
      getAuthFileIcon('opencode-go', 'light')
    );
  });

  test('resolves single plugin provider name and falls back to plugin when mixed', () => {
    const ocEntry: QuotaFileEntry = {
      type: 'plugin',
      file: { name: 'default.json', type: 'opencode-go', provider: 'opencode-go' },
    };
    const otherEntry: QuotaFileEntry = {
      type: 'plugin',
      file: { name: 'other.json', type: 'custom-p', provider: 'custom-p' },
    };
    const claudeEntry: QuotaFileEntry = {
      type: 'claude',
      file: { name: 'claude.json', type: 'claude', provider: 'claude' },
    };

    expect(resolvePluginDisplayProvider([claudeEntry, ocEntry])).toBe('opencode-go');
    expect(resolvePluginDisplayProvider([ocEntry, otherEntry])).toBe('plugin');
    expect(resolvePluginDisplayProvider([claudeEntry])).toBe('plugin');
  });
});
