import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  createResetGrantReader,
  resetGrantStorageKey,
  scheduleResetGrantRead,
  RESET_GRANT_CACHE_TTL_MS,
  RESET_GRANT_READ_DELAY_MS,
} from '../src/features/quota/providers/claude/resetGrantReads';
import {
  AnthropicResetGrantError,
  type AnthropicResetGrant,
  type AnthropicResetGrantStatus,
} from '../src/services/api/claudeResetGrants';

const status: AnthropicResetGrantStatus = {
  eligible: false,
  ineligibleReason: null,
  atLimit: false,
  grants: [],
  nextGrantId: null,
  weeklyResetsAt: null,
  cooldownUntil: null,
};
const deferred = () => {
  let resolve!: (value: AnthropicResetGrantStatus) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<AnthropicResetGrantStatus>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

test('waits 2000ms; cleanup cancels and stale sessions cannot dispatch', async () => {
  expect(RESET_GRANT_READ_DELAY_MS).toBe(2000);
  let reads = 0;
  let session = 1;
  const start = () => {
    reads += 1;
  };
  const cancel = scheduleResetGrantRead(start, () => true);
  const cancelStale = scheduleResetGrantRead(start, () => session === 1);
  const cancelActive = scheduleResetGrantRead(start, () => true);
  try {
    expect(reads).toBe(0);
    cancel(); // Effect cleanup: refresh, unmount, or connection change.
    session = 2; // Also guard a connection change before React cleanup runs.
    await Bun.sleep(1900);
    expect(reads).toBe(0);
    await Bun.sleep(200);
    expect(reads).toBe(1);
    await Bun.sleep(100);
    expect(reads).toBe(1);
  } finally {
    cancel();
    cancelStale();
    cancelActive();
  }
});

test('shares concurrent credential reads only within a session', async () => {
  let revision = 1;
  const requests: ReturnType<typeof deferred>[] = [];
  const read = createResetGrantReader({
    revision: () => revision,
    read: () => {
      const request = deferred();
      requests.push(request);
      return request.promise;
    },
  });
  const old = read('a');
  expect(read('a') === old).toBe(true);
  const other = read('b');
  expect(requests).toHaveLength(2);
  revision = 2;
  const fresh = read('a');
  expect(fresh === old).toBe(false);
  const staleResult = old.catch((error: unknown) => error);
  requests[0].resolve(status);
  expect(await staleResult).toMatchObject({ message: 'session' });
  expect(read('a') === fresh).toBe(true); // Old cleanup must not delete the new session read.
  const otherResult = other.catch((error: unknown) => error);
  requests[1].resolve(status);
  expect(await otherResult).toMatchObject({ message: 'session' });
  requests[2].resolve(status);
  expect(await fresh).toMatchObject({ lastIneligible: true, status: null });
  const next = read('a');
  expect(requests).toHaveLength(4);
  requests[3].resolve(status);
  await next;
});

test('without storage, failed reads are released without automatic retry', async () => {
  let calls = 0;
  const read = createResetGrantReader({
    revision: () => 1,
    read: async () => {
      calls += 1;
      throw new Error('rate limited');
    },
  });
  await expect(read('a')).rejects.toThrow('rate limited');
  expect(calls).toBe(1);
  await expect(read('a')).rejects.toThrow('rate limited');
  expect(calls).toBe(2);
});

describe('persisted reset grants', () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const memory = new Map<string, string>();
  beforeAll(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => memory.set(key, value),
      },
    });
  });
  afterAll(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  beforeEach(() => memory.clear());

  const START = Date.parse('2026-06-01T00:00:00Z');
  const grant = (id: string, endsAt: string | null): AnthropicResetGrant => ({
    id,
    label: id,
    resetsTotal: 1,
    resetsLeft: 1,
    startsAt: null,
    endsAt,
    clears: [],
    paused: false,
    usableNow: true,
    useRequiresLimit: false,
    percentUsed: {},
  });
  const eligible = (...grants: AnthropicResetGrant[]): AnthropicResetGrantStatus => ({
    ...status,
    eligible: true,
    grants,
  });
  const ids = (answer: { status: AnthropicResetGrantStatus | null }) =>
    answer.status?.grants.map((item) => item.id) ?? null;

  function setup() {
    const h = {
      now: START,
      calls: 0,
      answer: async () => eligible(grant('kept', null)),
    };
    const deps = {
      revision: () => 1,
      now: () => h.now,
      storageKey: () => 'key',
      read: () => {
        h.calls += 1;
        return h.answer();
      },
    };
    return Object.assign(h, { deps, read: createResetGrantReader(deps) });
  }

  test('a read error keeps the cached list and marks it stale', async () => {
    for (const [failure, code] of [
      [new AnthropicResetGrantError('rate_limited'), 'rate_limited'],
      [new AnthropicResetGrantError('upstream'), 'read_error'],
    ] as const) {
      memory.clear();
      const h = setup();
      await h.read('a');
      h.now += 1000;
      h.answer = async () => {
        throw failure;
      };
      await expect(h.read('a', true)).rejects.toBe(failure);
      const cached = await h.read('a');
      expect(h.calls).toBe(2); // The failure starts its own cooldown.
      expect(cached).toMatchObject({ stale: true, lastError: code, readAtMs: START });
      expect(ids(cached)).toEqual(['kept']);
    }
  });

  test('an ineligible answer keeps the cached list and surfaces the reason', async () => {
    const h = setup();
    await h.read('a');
    h.now += 1000;
    h.answer = async () => ({ ...status, ineligibleReason: 'cli_version' });
    const answer = await h.read('a', true);
    expect(answer).toMatchObject({
      stale: true,
      lastIneligible: true,
      lastIneligibleReason: 'cli_version',
      readAtMs: START,
    });
    expect(ids(answer)).toEqual(['kept']);
    expect(await h.read('a')).toEqual(answer);
    expect(h.calls).toBe(2);
  });

  test('a first answer that fails or is ineligible is throttled too', async () => {
    const h = setup();
    h.answer = async () => status;
    await h.read('ineligible');
    h.answer = async () => {
      throw new Error('down');
    };
    await expect(h.read('failed')).rejects.toThrow('down');
    for (const authIndex of ['ineligible', 'failed']) {
      expect(await h.read(authIndex)).toMatchObject({
        status: null,
        readAtMs: null,
        stale: true,
      });
    }
    expect(h.calls).toBe(2);
  });

  test('an eligible empty answer clears the cached list', async () => {
    const h = setup();
    await h.read('a');
    h.answer = async () => eligible();
    expect(ids(await h.read('a', true))).toEqual([]);
    expect(ids(h.read.restore('a'))).toEqual([]);
  });

  test('expired grants are dropped on read and on restore', async () => {
    const h = setup();
    h.answer = async () =>
      eligible(
        grant('expired', new Date(START).toISOString()),
        grant('later', new Date(START + 60_000).toISOString()),
        grant('open', null)
      );
    expect(ids(await h.read('a'))).toEqual(['later', 'open']);
    h.now += 60_000;
    expect(ids(h.read.restore('a'))).toEqual(['open']);
    expect(ids(await h.read('a'))).toEqual(['open']);
    expect(h.calls).toBe(1);
  });

  test('background reads wait out the cooldown, across reloads; manual reads do not', async () => {
    const h = setup();
    await h.read('a');
    h.now += RESET_GRANT_CACHE_TTL_MS - 1;
    const reloaded = createResetGrantReader(h.deps);
    expect(ids(await reloaded('a'))).toEqual(['kept']);
    expect(h.calls).toBe(1);
    await reloaded('a', true);
    expect(h.calls).toBe(2);
    h.now += RESET_GRANT_CACHE_TTL_MS;
    await reloaded('a');
    expect(h.calls).toBe(3);
  });

  test('a superseded read cannot overwrite the manual answer', async () => {
    const h = setup();
    const slow = deferred();
    h.answer = () => slow.promise;
    const background = h.read('a');
    h.answer = async () => eligible(grant('newer', null));
    await h.read('a', true);
    slow.resolve(eligible(grant('older', null)));
    await background;
    expect(ids(h.read.restore('a'))).toEqual(['newer']);
  });

  test('unreadable storage is ignored', async () => {
    for (const value of ['not json', '[]', '{"a":{"status":{"grants":null}}}']) {
      memory.set('key', value);
      const h = setup();
      expect(h.read.restore('a').status).toBeNull();
      expect(ids(await h.read('a'))).toEqual(['kept']);
    }
  });

  test('the storage key is scoped to the server and the management key', () => {
    const key = resetGrantStorageKey('https://one.invalid', 'secret');
    expect(key).toStartWith('prox.claude-reset-grants.v1.');
    expect(key).not.toContain('secret');
    expect(resetGrantStorageKey('https://one.invalid', 'secret')).toBe(key);
    expect(resetGrantStorageKey('https://two.invalid', 'secret')).not.toBe(key);
    expect(resetGrantStorageKey('https://one.invalid', 'other')).not.toBe(key);
  });
});
