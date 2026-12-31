import { describe, expect, test } from 'bun:test';
import { mergeCompanionReadingsIntoFiles } from '../src/features/quota/pool/normalize';
import type { CompanionReading } from '../src/services/api/quotaCompanion';
import type { AuthFileItem } from '../src/types';

const OLD = '2026-12-30T10:00:00Z';
const NEW = '2026-12-31T10:00:00Z';

const reading = (overrides: Partial<CompanionReading> = {}): CompanionReading => ({
  provider: 'claude',
  auth_index: 'a1',
  observed_at: NEW,
  windows: [],
  signals: { shared: 'companion', added: 'yes' },
  ...overrides,
});

const file = (overrides: Record<string, unknown> = {}): AuthFileItem => ({
  name: 'claude.json',
  type: 'claude',
  auth_index: 'a1',
  quota: { observed_at: OLD, signals: { shared: 'stored', kept: 'yes' } },
  ...overrides,
});

describe('mergeCompanionReadingsIntoFiles', () => {
  test('a newer companion reading wins and merges signals', () => {
    const files = [file()];
    const [merged] = mergeCompanionReadingsIntoFiles(files, [reading()]);
    expect(merged.quota).toEqual({
      observed_at: NEW,
      signals: { shared: 'companion', kept: 'yes', added: 'yes' },
    });
    expect(files[0].quota).toEqual(file().quota);
  });

  test('matches Codex files by provider and camel-case authIndex', () => {
    const [merged] = mergeCompanionReadingsIntoFiles(
      [{ name: 'codex.json', provider: ' Codex ', authIndex: 7 }],
      [reading({ provider: 'codex', auth_index: '7' })]
    );
    expect(merged.quota).toEqual({ observed_at: NEW, signals: reading().signals });
  });

  test('an older companion reading does not displace newer stored quota', () => {
    const files = [file({ quota: { observed_at: NEW, signals: { shared: 'stored' } } })];
    expect(mergeCompanionReadingsIntoFiles(files, [reading({ observed_at: OLD })])).toBe(files);
  });

  test('undated stored quota is replaced by a dated companion reading', () => {
    const [merged] = mergeCompanionReadingsIntoFiles(
      [file({ quota: { signals: { kept: 'yes' } } })],
      [reading()]
    );
    expect(merged.quota).toEqual({
      observed_at: NEW,
      signals: { kept: 'yes', shared: 'companion', added: 'yes' },
    });
  });

  test('leaves Antigravity and non-matching auth_index files untouched', () => {
    const antigravity = file({ name: 'ag.json', type: 'antigravity' });
    const other = file({ name: 'other.json', auth_index: 'b2' });
    const merged = mergeCompanionReadingsIntoFiles(
      [antigravity, other, file()],
      [reading({ provider: 'antigravity' }), reading()]
    );
    expect(merged[0]).toBe(antigravity);
    expect(merged[1]).toBe(other);
  });

  test('returns the original array when no reading is usable', () => {
    const files = [file()];
    const unusable = [
      reading({ signals: {} }),
      reading({ signals: undefined }),
      reading({ observed_at: 'not a date' }),
      reading({ auth_index: '' }),
      reading({ provider: 'codex' }),
    ];
    expect(mergeCompanionReadingsIntoFiles(files, unusable)).toBe(files);
    expect(mergeCompanionReadingsIntoFiles(files, [])).toBe(files);
  });
});
