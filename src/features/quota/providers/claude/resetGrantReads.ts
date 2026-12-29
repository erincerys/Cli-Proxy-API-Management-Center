import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { apiClient } from '@/services/api/client';
import {
  AnthropicResetGrantError,
  readClaudeResetGrants,
  type AnthropicResetGrantStatus,
} from '@/services/api/claudeResetGrants';
import { useAuthStore } from '@/stores/useAuthStore';

export const RESET_GRANT_READ_DELAY_MS = 2000;
export const RESET_GRANT_CACHE_TTL_MS = 30 * 60 * 1000;
const RESET_GRANT_STORAGE_PREFIX = 'prox.claude-reset-grants.v1.';

export type ResetGrantReadError = 'rate_limited' | 'read_error';

/** What a card shows: the last good list plus how the latest attempt went. */
export interface ResetGrantSnapshot {
  status: AnthropicResetGrantStatus | null;
  readAtMs: number | null;
  stale: boolean;
  lastError: ResetGrantReadError | null;
  lastIneligible: boolean;
  lastIneligibleReason: string | null;
}

type CacheEntry = Omit<ResetGrantSnapshot, 'stale'> & { lastAttemptAtMs: number };

export const EMPTY_RESET_GRANT_SNAPSHOT: ResetGrantSnapshot = {
  status: null,
  readAtMs: null,
  stale: false,
  lastError: null,
  lastIneligible: false,
  lastIneligibleReason: null,
};

/** Scoped to a server and principal; the management key itself is never stored. */
export function resetGrantStorageKey(apiBase: string, managementKey: string): string {
  return `${RESET_GRANT_STORAGE_PREFIX}${bytesToHex(sha256(new TextEncoder().encode(`${apiBase}\0${managementKey}`)))}`;
}

export function pruneExpiredGrants(
  status: AnthropicResetGrantStatus,
  nowMs: number
): AnthropicResetGrantStatus {
  return {
    ...status,
    grants: status.grants.filter((grant) => {
      if (grant.endsAt === null) return true;
      const endsAtMs = Date.parse(grant.endsAt);
      return !(Number.isFinite(endsAtMs) && endsAtMs <= nowMs);
    }),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readEntries(key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function readEntry(key: string, authIndex: string): CacheEntry | undefined {
  const entry = readEntries(key)[authIndex];
  if (!isRecord(entry)) return undefined;
  const { status } = entry;
  if (
    status !== null &&
    !(isRecord(status) && Array.isArray(status.grants) && status.grants.every(isRecord))
  )
    return undefined;
  return entry as unknown as CacheEntry;
}

function writeEntry(key: string, authIndex: string, entry: CacheEntry) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...readEntries(key), [authIndex]: entry }));
  } catch {
    /* Without storage the card still shows this answer; it just cannot be restored. */
  }
}

function toSnapshot(entry: CacheEntry | undefined, nowMs: number): ResetGrantSnapshot {
  if (!entry) return EMPTY_RESET_GRANT_SNAPSHOT;
  return {
    status: entry.status !== null ? pruneExpiredGrants(entry.status, nowMs) : null,
    readAtMs: entry.readAtMs,
    stale: Boolean(entry.lastError || entry.lastIneligible),
    lastError: entry.lastError ?? null,
    lastIneligible: Boolean(entry.lastIneligible),
    lastIneligibleReason: entry.lastIneligibleReason ?? null,
  };
}

export function resetGrantReadError(error: unknown): ResetGrantReadError {
  return error instanceof AnthropicResetGrantError && error.code === 'rate_limited'
    ? 'rate_limited'
    : 'read_error';
}

/** One delayed attempt per effect activation, never an automatic retry. */
export function scheduleResetGrantRead(start: () => void, current: () => boolean) {
  const timeout = setTimeout(() => {
    if (current()) start();
  }, RESET_GRANT_READ_DELAY_MS);
  return () => clearTimeout(timeout);
}

const defaultDependencies = {
  revision: () => apiClient.getConnectionRevision(),
  read: readClaudeResetGrants,
  now: () => Date.now(),
  storageKey: () => {
    const { apiBase, managementKey } = useAuthStore.getState();
    return resetGrantStorageKey(apiBase, managementKey);
  },
};

/** Only card reads are shared and cached. Spending still performs its own fresh preflight reads. */
export function createResetGrantReader(overrides: Partial<typeof defaultDependencies> = {}) {
  const deps = { ...defaultDependencies, ...overrides };
  let session = deps.revision();
  const inFlight = new Map<string, Promise<ResetGrantSnapshot>>();
  /** `force` is a user's own request: it skips the cooldown and any read already running. */
  const read = (authIndex: string, force = false): Promise<ResetGrantSnapshot> => {
    const revision = deps.revision();
    if (revision !== session) {
      session = revision;
      inFlight.clear();
    }
    const key = deps.storageKey();
    if (!force) {
      const existing = inFlight.get(authIndex);
      if (existing) return existing;
      const cached = readEntry(key, authIndex);
      if (
        cached &&
        deps.now() - (cached.lastAttemptAtMs ?? cached.readAtMs ?? 0) < RESET_GRANT_CACHE_TTL_MS
      )
        return Promise.resolve(toSnapshot(cached, deps.now()));
    }
    const settle = (
      outcome: Pick<CacheEntry, 'lastError' | 'lastIneligible' | 'lastIneligibleReason'>,
      good?: AnthropicResetGrantStatus
    ) => {
      if (deps.revision() !== revision) throw new Error('session');
      const nowMs = deps.now();
      const prior = readEntry(key, authIndex);
      const entry: CacheEntry = {
        status: good ? pruneExpiredGrants(good, nowMs) : (prior?.status ?? null),
        readAtMs: good ? nowMs : (prior?.readAtMs ?? null),
        lastAttemptAtMs: nowMs,
        ...outcome,
      };
      // A forced read supersedes this one; its older answer must not replace the newer.
      if (inFlight.get(authIndex) === request) writeEntry(key, authIndex, entry);
      return toSnapshot(entry, nowMs);
    };
    const request: Promise<ResetGrantSnapshot> = deps
      .read(authIndex)
      .then(
        (result) =>
          result.eligible
            ? settle({ lastError: null, lastIneligible: false, lastIneligibleReason: null }, result)
            : settle({
                lastError: null,
                lastIneligible: true,
                lastIneligibleReason: result.ineligibleReason,
              }),
        (error: unknown) => {
          settle({
            lastError: resetGrantReadError(error),
            lastIneligible: false,
            lastIneligibleReason: null,
          });
          throw error;
        }
      )
      .finally(() => {
        if (inFlight.get(authIndex) === request) inFlight.delete(authIndex);
      });
    inFlight.set(authIndex, request);
    return request;
  };
  /** Synchronous cache view for a card's first paint. */
  const restore = (authIndex: string) =>
    toSnapshot(readEntry(deps.storageKey(), authIndex), deps.now());
  return Object.assign(read, { restore });
}

export const readResetGrantsForCard = createResetGrantReader();
