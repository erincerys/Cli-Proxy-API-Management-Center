import { describe, expect, test } from 'bun:test';
import { parse as parseYaml } from 'yaml';
import { parseRoutingStrategy } from '../src/hooks/useVisualConfig';
import { searchConfigFields } from '../src/features/config/searchIndex';
import { runVisualConfig } from './helpers/visualConfig';

describe('visual config routing strategy', () => {
  test('recognizes the weighted-round-robin backend value', () => {
    expect(parseRoutingStrategy('weighted-round-robin')).toBe('weighted-round-robin');
    expect(parseRoutingStrategy('weightedroundrobin')).toBe('weighted-round-robin');
    expect(parseRoutingStrategy('wrr')).toBe('weighted-round-robin');
    expect(parseRoutingStrategy('fill-first')).toBe('fill-first');
    expect(parseRoutingStrategy('fillfirst')).toBe('fill-first');
    expect(parseRoutingStrategy('ff')).toBe('fill-first');
    expect(parseRoutingStrategy(undefined)).toBe('round-robin');
  });

  test('treats the removed fill-most-used strategy as unknown', () => {
    expect(parseRoutingStrategy('fill-most-used')).toBe('round-robin');
  });

  test('preserves an unknown saved strategy during unrelated edits', () => {
    const yaml = 'server: {port: 8317}\nrouting: {strategy: fill-most-used}\n';
    const config = runVisualConfig(yaml, [{ port: '9000' }]);
    expect(config.visualValues.routingStrategy).toBe('round-robin');
    expect(parseYaml(config.applyVisualChangesToYaml(yaml))).toEqual({
      server: { port: 9000 },
      routing: { strategy: 'fill-most-used' },
    });
  });

  test.each(['weighted-round-robin', 'fill-first'] as const)(
    'writes the canonical value when selecting %s',
    (routingStrategy) => {
      const yaml = 'routing:\n  strategy: round-robin\n';
      const config = runVisualConfig(yaml, [{ routingStrategy }]);
      expect(parseYaml(config.applyVisualChangesToYaml(yaml))).toEqual({
        routing: { strategy: routingStrategy },
      });
    }
  );

  test.each(['weighted-round-robin', 'wrr', 'fill-first'])(
    'finds routing strategy by %s',
    (query) => {
      expect(searchConfigFields(query, (key) => key).map(({ fieldId }) => fieldId)).toContain(
        'routingStrategy'
      );
    }
  );
});
