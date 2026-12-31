import { describe, expect, test } from 'bun:test';
import { announcedResets, safeLink } from '../src/features/quota/pool/announcements';
import { DAY } from '../src/features/quota/pool/model';

const NOW = 1_793_000_000_000;

describe('announced resets', () => {
  test('links only http and https addresses', () => {
    expect(safeLink('https://codex-resets.com/a')).toBe('https://codex-resets.com/a');
    expect(safeLink('http://example.com/')).toBe('http://example.com/');
    for (const url of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', '/a', ''])
      expect(safeLink(url)).toBeNull();
  });

  test('keeps upcoming and recent announcements in time order', () => {
    const item = (days: number, title: string) => ({
      at: new Date(NOW + days * DAY).toISOString(),
      title,
      url: '',
    });
    expect(
      announcedResets(
        [item(1, 'next'), item(-8, 'old'), item(-1, 'recent'), { at: '', title: 'x', url: '' }],
        NOW
      ).map((r) => r.title)
    ).toEqual(['recent', 'next']);
  });
});
