/**
 * Provider quota card: identity, loading/error state, quota body, and actions.
 * Numbers already on screen stay visible while refreshing or after a failed read.
 */

import { useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconRefreshCw } from '@/components/ui/icons';
import { useNow } from '@/hooks/useNow';
import type { ClaudeQuotaState, DevinQuotaState, ResolvedTheme } from '@/types';
import { formatRelativeInstant, resolveQuotaErrorMessage } from '@/utils/quota';
import { getQuotaDisplayName } from '@/utils/quota/identity';
import {
  getAuthFileIcon,
  getThemeSurfaceIconBackground,
  getTypeLabel,
  isThemeSurfaceIconProvider,
} from '@/features/authFiles/constants';
import { bindQuotaClasses } from '../types';
import { QUOTA_ADAPTERS, type QuotaCardState } from '../providers';
import { isQuotaRefreshDisabled, type QuotaFileEntry } from '../logic';
import { useClaudeResetGrants } from '../providers/claude/ClaudeResetGrants';
import { ClaudeResetGrantDetails } from '../providers/claude/ClaudeResetGrantDetails';
import { ClaudeResetBadgeContext } from '../providers/claude/resetBadgeContext';
import { hasQuotaData } from '../hooks/useQuotaBatchLoader';
import { parseQuotaTimestamp, resolveQuotaReading } from '../pool/normalize';
import bodyStyles from './QuotaBody.module.scss';
import styles from './QuotaCard.module.scss';

/** Bind the quota-page styles to the shared rendering contract. */
const quotaClasses = bindQuotaClasses(bodyStyles, 'QuotaBody.module.scss');

export type QuotaCardProps = {
  entry: QuotaFileEntry;
  showEmails?: boolean;
  quota?: QuotaCardState;
  resolvedTheme: ResolvedTheme;
  canRefresh: boolean;
  resetting: boolean;
  /** Initial cascade delay; null disables entrance motion for later mounts. */
  entranceDelayMs?: number | null;
  /** Page-owned usage history, shown under the quota rows. */
  usageSlot?: ReactNode;
  onRefresh: () => void;
  onReset: () => void;
};

export function QuotaCard(props: QuotaCardProps) {
  const {
    entry,
    quota,
    resolvedTheme,
    canRefresh,
    resetting,
    entranceDelayMs,
    onRefresh,
    onReset,
  } = props;
  const { t, i18n } = useTranslation();
  const now = useNow();
  const adapter = QUOTA_ADAPTERS[entry.type];
  const file = entry.file;
  const displayName = props.showEmails
    ? getQuotaDisplayName(file)
    : file.name.replace(/[^@\s]+@[^@\s]+/g, '••••');

  // Capture the entrance delay only at mount, without a render-time ref read.
  const [mountEntranceDelayMs] = useState<number | null>(entranceDelayMs ?? null);
  const entranceStyle =
    mountEntranceDelayMs === null
      ? undefined
      : ({ '--card-delay': `${mountEntranceDelayMs}ms` } as CSSProperties);

  const status = quota?.status ?? 'idle';
  const loading = status === 'loading';

  // Claude and Codex may show stored numbers the quota store has never fetched.
  const reading =
    entry.type === 'claude' || entry.type === 'codex' ? resolveQuotaReading(entry, quota) : null;
  const shownQuota: QuotaCardState | undefined = reading?.windows.length
    ? ({
        ...(quota ?? { ...adapter.buildLoadingState(), status: 'success' }),
        windows: reading.windows,
        observedAt:
          reading.observedAtMs === null ? null : new Date(reading.observedAtMs).toISOString(),
      } as QuotaCardState)
    : quota;
  const hasNumbers = hasQuotaData(shownQuota);
  const observedAtMs = reading
    ? reading.observedAtMs
    : entry.type === 'devin'
      ? ((quota as DevinQuotaState | undefined)?.observedAtMs ?? null)
      : parseQuotaTimestamp((quota as { observedAt?: unknown } | undefined)?.observedAt);

  // The store's state, not the merged one: its identity must not change on every poll.
  const claudeReset = useClaudeResetGrants(
    file,
    entry.type === 'claude' && status !== 'idle',
    !canRefresh || loading || resetting,
    quota,
    onRefresh,
    (shownQuota as ClaudeQuotaState | undefined)?.windows
  );
  const providerType =
    entry.type === 'plugin'
      ? String(
          file.quotaProvider ?? file['quota_provider'] ?? file.provider ?? file.type ?? 'plugin'
        )
      : entry.type;
  const iconSrc = getAuthFileIcon(providerType, resolvedTheme);
  const typeLabel = getTypeLabel(t, providerType);
  const errorMessage = resolveQuotaErrorMessage(
    t,
    quota?.errorStatus,
    quota?.error || t('common.unknown_error')
  );
  const emptyHint = t(
    entry.type === 'antigravity'
      ? 'antigravity_quota.no_reading_yet'
      : 'quota_management.not_read_yet'
  );
  const errorStrip = (
    <div className={styles.errorStrip} role="alert">
      {t(`${adapter.i18nPrefix}.load_failed`, { message: errorMessage })}
    </div>
  );
  // Claude banked resets join the plan chip row; their expiry list follows it.
  const showClaudeReset = entry.type === 'claude' && status === 'success';
  const claudePlanItems = showClaudeReset ? (
    <span className={quotaClasses.codexPlanItem}>
      <span className={quotaClasses.codexPlanLabel}>{t('claude_reset.remaining')}</span>
      <span
        className={claudeReset.stale ? quotaClasses.codexPlanLabel : quotaClasses.codexPlanValue}
      >
        {claudeReset.count ?? '--'}
      </span>
      {claudeReset.stale && (
        <span role="status" className={quotaClasses.codexResetCreditsError}>
          {t(`claude_reset.${claudeReset.readMessage}`, {
            reason: claudeReset.ineligibleReason,
          })}
        </span>
      )}
    </span>
  ) : undefined;
  const claudeAfterPlan = showClaudeReset ? (
    <>
      <ClaudeResetGrantDetails grants={claudeReset.grants} classes={quotaClasses} />
      {claudeReset.message && claudeReset.message !== claudeReset.readMessage && (
        <div role="status" className={quotaClasses.codexResetCreditsError}>
          {t(`claude_reset.${claudeReset.message}`)}
        </div>
      )}
    </>
  ) : undefined;
  const showReset =
    status === 'success' &&
    Boolean(adapter.resetQuota) &&
    quota !== undefined &&
    Boolean(adapter.canResetQuota?.(quota));

  return (
    <article
      className={`${styles.card} ${mountEntranceDelayMs === null ? '' : styles.cardEnter}`}
      style={entranceStyle}
    >
      {props.usageSlot && <div className={styles.topBorderBar}>{props.usageSlot}</div>}
      <header className={styles.head}>
        <span
          className={styles.iconWrap}
          title={typeLabel}
          style={
            isThemeSurfaceIconProvider(providerType)
              ? { background: getThemeSurfaceIconBackground(resolvedTheme) }
              : undefined
          }
        >
          {iconSrc ? (
            <img src={iconSrc} alt="" className={styles.icon} />
          ) : (
            <span className={styles.iconFallback}>{typeLabel.slice(0, 1).toUpperCase()}</span>
          )}
        </span>
        <span className={styles.fileName} title={displayName}>
          {displayName}
          {props.showEmails && file.email && !displayName.includes(file.email)
            ? ` · ${file.email}`
            : ''}
        </span>
        {observedAtMs !== null && (
          <time
            className={quotaClasses.quotaResetRelative}
            dateTime={new Date(observedAtMs).toISOString()}
            title={new Date(observedAtMs).toLocaleString(i18n.resolvedLanguage)}
          >
            {/* The minute clock can trail a fresh reading; never call it the future. */}
            {formatRelativeInstant(
              observedAtMs,
              Math.max(now, observedAtMs),
              i18n.resolvedLanguage
            )}
          </time>
        )}
      </header>

      <div className={styles.body}>
        {hasNumbers && shownQuota ? (
          <>
            {loading && (
              <div role="status" aria-busy="true" className={quotaClasses.quotaMessage}>
                {t(`${adapter.i18nPrefix}.loading`)}
              </div>
            )}
            <ClaudeResetBadgeContext.Provider
              value={
                showClaudeReset
                  ? {
                      grants: claudeReset.grants,
                      canConfirm: claudeReset.canConfirmFor,
                      confirm: claudeReset.confirmFor,
                    }
                  : null
              }
            >
              <adapter.Body
                quota={shownQuota}
                classes={quotaClasses}
                planItems={claudePlanItems}
                afterPlan={claudeAfterPlan}
              />
            </ClaudeResetBadgeContext.Provider>
            {status === 'error' && errorStrip}
          </>
        ) : status === 'idle' ? (
          <button
            type="button"
            className={styles.idleBody}
            onClick={claudeReset.refresh}
            disabled={!canRefresh}
          >
            <IconRefreshCw size={15} aria-hidden="true" className={styles.idleGlyph} />
            <span className={styles.idleHint}>{emptyHint}</span>
          </button>
        ) : loading ? (
          <div className={styles.skeleton} aria-busy="true">
            <span className={styles.srOnly}>{t(`${adapter.i18nPrefix}.loading`)}</span>
            {[0, 1].map((row) => (
              <div key={row} className={styles.skeletonRow} aria-hidden="true">
                <span className={styles.skeletonLabel} />
                <span className={styles.skeletonTrack} />
              </div>
            ))}
          </div>
        ) : (
          <>
            {status === 'error' && errorStrip}
            <div className={styles.idleHint}>{emptyHint}</div>
          </>
        )}
      </div>

      {(status !== 'idle' || hasNumbers) && (
        <footer className={styles.actionRow}>
          {entry.type === 'claude' && status !== 'idle' && (
            <button
              type="button"
              className={styles.actionPill}
              disabled={claudeReset.blocked}
              onClick={claudeReset.confirm}
              title={t(`claude_reset.${claudeReset.buttonLabel}`)}
            >
              <IconRefreshCw size={13} className={claudeReset.busy ? styles.spinning : undefined} />
              {t(`claude_reset.${claudeReset.buttonLabel}`)}
            </button>
          )}
          {showReset && (
            <button
              type="button"
              className={styles.actionPill}
              onClick={onReset}
              disabled={!canRefresh || loading || resetting}
              title={t('codex_quota.reset_button')}
            >
              <IconRefreshCw size={13} className={resetting ? styles.spinning : undefined} />
              {t('codex_quota.reset_button')}
            </button>
          )}
          <button
            type="button"
            className={styles.actionPill}
            onClick={claudeReset.refresh}
            disabled={isQuotaRefreshDisabled(canRefresh, loading, resetting || claudeReset.busy)}
            title={t('auth_files.quota_refresh_hint')}
          >
            <IconRefreshCw size={13} className={loading ? styles.spinning : undefined} />
            {t('auth_files.quota_refresh_single')}
          </button>
        </footer>
      )}
    </article>
  );
}
