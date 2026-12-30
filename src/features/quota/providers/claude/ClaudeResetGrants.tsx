import { createElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import { useAuthStore } from '@/stores/useAuthStore';
import { useNotificationStore } from '@/stores';
import { authFilesApi } from '@/services/api';
import { apiClient } from '@/services/api/client';
import type { AuthFileItem } from '@/types';
import type { AnthropicResetWindow } from '@/services/api/claudeResetGrants';
import { describeReset, type EffectWindow } from './resetEffects';
import { ResetConfirmation } from './ResetConfirmation';
import { normalizeAuthIndex } from '@/utils/quota';
import {
  resetGrantOperations,
  RETRY_WINDOW_MS,
  ResetGrantPreflightError,
  resetGrantFailureMessageKey,
} from './resetGrantOperations';
import { selectResetGrant } from './selectResetGrant';
import {
  EMPTY_RESET_GRANT_SNAPSHOT,
  readResetGrantsForCard,
  resetGrantReadError,
  scheduleResetGrantRead,
  type ResetGrantSnapshot,
} from './resetGrantReads';

const restoreSnapshot = (authIndex: string | null) =>
  authIndex ? readResetGrantsForCard.restore(authIndex) : EMPTY_RESET_GRANT_SNAPSHOT;

function readMessageKey({ lastError, lastIneligible, lastIneligibleReason }: ResetGrantSnapshot) {
  if (lastError) return lastError;
  if (!lastIneligible) return '';
  return lastIneligibleReason === null ? 'ineligible' : 'ineligible_reason';
}

/** Card-owned reads; the session-scoped journal owns spending and ambiguous retries. */
export function useClaudeResetGrants(
  file: AuthFileItem,
  enabled: boolean,
  disabled: boolean,
  refreshToken: unknown,
  onRefresh: () => void,
  /** Windows on screen, so the dialog can name what stays limited. */
  windows: readonly EffectWindow[] = []
) {
  const { t } = useTranslation();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const [session] = useState(() => apiClient.getConnectionRevision());
  const sessionActive =
    connectionStatus === 'connected' && session === apiClient.getConnectionRevision();
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const showNotification = useNotificationStore((state) => state.showNotification);
  const now = useNow();
  const authIndex = normalizeAuthIndex(file.auth_index ?? file.authIndex);
  const key = JSON.stringify([file.name, authIndex]);
  const [held, setHeld] = useState(() => ({ key, snapshot: restoreSnapshot(authIndex) }));
  // A card that now stands for another account must not keep the previous one's list.
  if (held.key !== key) setHeld({ key, snapshot: restoreSnapshot(authIndex) });
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const lock = useRef(false);
  const generation = useRef(0);
  // Survives effect restarts until a read is actually dispatched.
  const forceNext = useRef(false);
  useEffect(() => {
    const version = ++generation.current;
    if (!enabled || disabled || !sessionActive || !authIndex) return;
    let cancelled = false;
    const current = () =>
      !cancelled && version === generation.current && session === apiClient.getConnectionRevision();
    const cancelRead = scheduleResetGrantRead(() => {
      const force = forceNext.current;
      forceNext.current = false;
      void readResetGrantsForCard(authIndex, force).then(
        (result) => {
          if (!current()) return;
          setHeld(({ snapshot }) => ({
            key,
            // Without a stored good read, keep whatever this card already shows.
            snapshot: result.status
              ? result
              : { ...result, status: snapshot.status, readAtMs: snapshot.readAtMs },
          }));
        },
        (error: unknown) => {
          if (!current()) return;
          setHeld(({ snapshot }) => ({
            key,
            snapshot: {
              ...snapshot,
              stale: true,
              lastError: resetGrantReadError(error),
              lastIneligible: false,
              lastIneligibleReason: null,
            },
          }));
        }
      );
    }, current);
    return () => {
      cancelled = true;
      cancelRead();
      generation.current += 1;
    };
  }, [authIndex, key, enabled, disabled, sessionActive, session, refreshToken, reload]);

  // Never show one connection's list under another.
  const snapshot =
    session === apiClient.getConnectionRevision() ? held.snapshot : EMPTY_RESET_GRANT_SNAPSHOT;
  const { status, readAtMs, stale } = snapshot;
  const readMessage = readMessageKey(snapshot);
  const operation = resetGrantOperations.inspect(key);
  const pending = operation && !operation.code ? operation : undefined;
  const expired = Boolean(pending && now - pending.createdAt >= RETRY_WINDOW_MS);
  // A stale list cannot start a spend; retrying an unresolved claim does not depend on it.
  const selected =
    pending?.grantId ?? (status && !stale ? selectResetGrant(status, now)?.id : undefined);
  const unavailable = disabled || !sessionActive || !authIndex || busy || expired;
  const blocked = unavailable || !selected;
  /** The grant a window's badge would spend. An unresolved claim is always retried first. */
  const selectFor = (window: AnthropicResetWindow) => {
    if (!status) return undefined;
    const grants = status.grants.filter((grant) => grant.clears.includes(window));
    if (pending) {
      return grants.some((grant) => grant.id === pending.grantId) ? pending.grantId : undefined;
    }
    return stale ? undefined : selectResetGrant({ ...status, grants }, now)?.id;
  };
  const openDialog = (grantId: string | undefined) => {
    if (unavailable || lock.current || !grantId || !authIndex) return;
    const version = generation.current;
    const current = () =>
      session === apiClient.getConnectionRevision() && version === generation.current;
    showConfirmation({
      title: t('claude_reset.title'),
      message: createElement(ResetConfirmation, {
        lead: t(pending ? 'claude_reset.retry_confirm' : 'claude_reset.confirm_text', {
          name: file.name,
        }),
        effects: describeReset(status?.grants ?? [], grantId, windows, now),
        retry: Boolean(pending),
        nowMs: now,
      }),
      confirmText: t(pending ? 'claude_reset.retry' : 'claude_reset.confirm'),
      variant: 'primary',
      onConfirm: async () => {
        if (!current() || lock.current || useAuthStore.getState().connectionStatus !== 'connected')
          return;
        lock.current = true;
        setBusy(true);
        try {
          const answer = await resetGrantOperations.run(key, authIndex, grantId);
          if (!current()) return;
          const succeeded =
            !answer.unresolved && (answer.code === 'reset' || answer.code === 'already_used');
          if (succeeded) {
            // CPA keeps its own cooldown, so a settled reset has to clear it as well.
            try {
              const result = await authFilesApi.resetCooldown(authIndex);
              if (!current()) return;
              if (result.status !== 'ok' || result.auth_index !== authIndex) {
                throw new Error('Invalid cooldown reset response');
              }
            } catch {
              if (current()) showNotification(t('claude_reset.reset_cooldown_failed'), 'error');
              return;
            }
          }
          showNotification(
            t(`claude_reset.${answer.unresolved ? 'unknown' : answer.code}`),
            succeeded ? 'success' : 'error'
          );
        } catch (error: unknown) {
          if (!current()) return;
          const unresolved = resetGrantOperations.inspect(key);
          showNotification(
            t(
              unresolved && !unresolved.code
                ? 'claude_reset.unknown'
                : resetGrantFailureMessageKey(error),
              {
                code: error instanceof ResetGrantPreflightError ? error.reason : '',
              }
            ),
            'error'
          );
        } finally {
          lock.current = false;
          // A concurrent page-wide refresh can invalidate this read generation.
          // Release the local lock regardless, but never refresh a replacement account.
          setBusy(false);
          forceNext.current = true;
          setReload((value) => value + 1);
          if (current()) onRefresh();
        }
      },
    });
  };
  const confirm = () => openDialog(selected);
  const confirmFor = (window: AnthropicResetWindow) => openDialog(selectFor(window));
  const canConfirmFor = (window: AnthropicResetWindow) =>
    !unavailable && Boolean(selectFor(window));
  /** The card's own refresh button: its grant read skips the cooldown. */
  const refresh = () => {
    forceNext.current = true;
    onRefresh();
  };
  return {
    count: status?.grants.reduce((sum, grant) => sum + grant.resetsLeft, 0) ?? null,
    grants: status?.grants ?? [],
    busy,
    blocked,
    confirm,
    confirmFor,
    canConfirmFor,
    refresh,
    stale,
    readAtMs,
    readMessage,
    ineligibleReason: snapshot.lastIneligibleReason,
    message: pending ? (expired ? 'expired' : 'unknown') : readMessage,
    buttonLabel: pending ? 'retry' : 'use',
  };
}
