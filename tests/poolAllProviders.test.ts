import { describe, expect, test } from 'bun:test';
import {
  projectAllProviders,
  providerPointValue,
  type ProviderInput,
} from '../src/features/quota/pool/allProvidersModel';
import { aggregate, DAY, HOUR, type Vertex } from '../src/features/quota/pool/model';

const NOW = 1_793_000_000_000;
const UNTIL = NOW + 2 * DAY;
const provider = (
  name: string,
  remaining: number,
  resetInHours: number,
  burn: number | null,
  usdPerPoint: number | null = 1
): ProviderInput => ({
  pool: aggregate(
    [
      {
        id: name,
        provider: name,
        capacity: 100,
        windows: [{ id: 'weekly', remaining, resetAt: NOW + resetInHours * HOUR }],
      },
    ],
    NOW
  )[0],
  burn,
  usdPerPoint,
});
/** The last vertex at an instant, i.e. the value once its events have applied. */
const at = (points: Vertex[], hours: number) =>
  points.filter((p) => p.at === NOW + hours * HOUR).at(-1)?.value;

describe('all-providers projection', () => {
  test('moves a dry provider demand to the other one', () => {
    // $20 of $200 and $100 of $100; demand $10/h and $5/h.
    const result = projectAllProviders(
      [provider('claude', 10, 100, 5, 2), provider('codex', 100, 100, 5, 1)],
      NOW,
      UNTIL
    );
    expect(result.available).toBeCloseTo(40); // 120 of 300
    expect(result.burn).toBeCloseTo(5); // $15/h of $300
    // Claude is dry at 2h with $90 left in Codex, which then takes all $15/h.
    expect(at(result.points, 2)).toBeCloseTo(30);
    expect(result.emptyAt).toBe(NOW + 8 * HOUR);
  });

  test('splits spilled demand in proportion to what is left', () => {
    // $9/h from the dry provider splits 6:3 over $60 and $30.
    const result = projectAllProviders(
      [provider('claude', 0, 100, 9), provider('codex', 60, 100, 0), provider('xai', 30, 100, 0)],
      NOW,
      UNTIL
    );
    expect(at(result.points, 5)).toBeCloseTo(15); // 45 of 300
    expect(result.emptyAt! - NOW).toBeCloseTo(10 * HOUR, -1);
  });

  test('returns demand to a provider when it resets', () => {
    const result = projectAllProviders(
      [provider('claude', 10, 4, 10), provider('codex', 100, 100, 5)],
      NOW,
      UNTIL
    );
    expect(at(result.points, 1)).toBeCloseTo(47.5); // Claude dry, Codex 95
    // Codex carried $15/h until 4h (50 left), then Claude is back with 100.
    expect(at(result.points, 4)).toBeCloseTo(75);
    expect(result.points.find((p) => p.kind === 'reset')?.boost).toBeCloseTo(50);
    // Each takes its own demand again: the pool is empty when 80 + 40 have drained.
    const drained = projectAllProviders(
      [provider('claude', 10, 4, 10), provider('codex', 100, 100, 5)],
      NOW,
      NOW + 6 * HOUR
    );
    expect(at(drained.points, 6)).toBeCloseTo(60); // 80 + 40 of 200
  });

  test('loses demand while every provider is dry', () => {
    const result = projectAllProviders(
      [provider('claude', 10, 5, 10), provider('codex', 10, 10, 10)],
      NOW,
      NOW + 6 * HOUR
    );
    expect(result.emptyAt).toBe(NOW + HOUR);
    expect(result.points.find((p) => p.kind === 'empty')).toMatchObject({
      at: NOW + HOUR,
      value: 0,
    });
    // Claude returns full at 5h: no backlog from the four dry hours is taken from it.
    expect(at(result.points, 5)).toBeCloseTo(50);
    // Codex is still dry, so Claude now takes $20/h.
    expect(at(result.points, 6)).toBeCloseTo(40);
  });

  test('omits a provider without a dollar value and names it', () => {
    const known = [provider('claude', 50, 100, 5), provider('codex', 100, 100, 5)];
    const result = projectAllProviders(
      [...known, provider('antigravity', 100, 100, 50, null)],
      NOW,
      UNTIL
    );
    expect(result.included).toEqual(['claude', 'codex']);
    expect(result.omitted).toEqual([{ provider: 'antigravity', reason: 'value' }]);
    expect(result.points).toEqual(projectAllProviders(known, NOW, UNTIL).points);
  });

  test('omits a provider with missing quota', () => {
    const incomplete = provider('codex', 100, 100, 5);
    incomplete.pool.unknown = 1;
    const result = projectAllProviders([provider('claude', 50, 100, 5), incomplete], NOW, UNTIL);
    expect(result.omitted).toEqual([{ provider: 'codex', reason: 'quota' }]);
  });

  test('does not forecast while a burn is unmeasured, unless usage is off', () => {
    const inputs = [provider('claude', 50, 100, null), provider('codex', 100, 100, 5)];
    const waiting = projectAllProviders(inputs, NOW, UNTIL);
    expect(waiting.burn).toBeNull();
    expect(waiting.points).toHaveLength(1);
    expect(projectAllProviders(inputs, NOW, UNTIL, [], 0).points.length).toBeGreaterThan(1);
    // The measured rate is reported unscaled: $10/h of $200.
    const measured = [provider('claude', 50, 100, 5), provider('codex', 100, 100, 5)];
    expect(projectAllProviders(measured, NOW, UNTIL, [], 0.5).burn).toBeCloseTo(5);
  });
});

describe('provider dollar value', () => {
  const value = (window: string, usd: number | null, provider = 'claude') => ({
    provider,
    window,
    usd_per_point: usd,
    sample_points: 20,
    from: new Date(NOW - 2 * DAY).toISOString(),
    to: new Date(NOW).toISOString(),
  });

  test('uses the long window and never the five-hour one', () => {
    expect(
      providerPointValue([value('primary', 0.01), value('secondary', 0.4)], 'claude', [])
    ).toBe(0.4);
    expect(providerPointValue([value('seven_day', 0.42)], 'claude', [])).toBe(0.42);
    expect(providerPointValue([value('primary', 0.01)], 'claude', [])).toBeNull();
    expect(providerPointValue([value('secondary', null)], 'claude', [])).toBeNull();
    expect(providerPointValue(undefined, 'claude', [])).toBeNull();
  });

  test('weights a past promotion by the time it was active', () => {
    // Double capacity for one of the two sampled days: average 1.5.
    expect(
      providerPointValue([value('secondary', 0.6)], 'claude', [
        { provider: 'claude', multiplier: 2, start: NOW - DAY, end: NOW + DAY, label: '' },
      ])
    ).toBeCloseTo(0.4);
  });
});
