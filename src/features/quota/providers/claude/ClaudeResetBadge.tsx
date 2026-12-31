import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import { parseIsoToMs } from '@/utils/quota';
import { formatExactExpiry } from '../../resetSchedule';
import { ClaudeResetBadgeContext } from './resetBadgeContext';
import { grantsClearing, RESET_WINDOW_BY_ROW_ID } from './resetEffects';
import styles from './ClaudeResetBadge.module.scss';

/** Ticket on a window that a banked reset would clear. */
export function ClaudeResetBadge({ rowId, label }: { rowId: string; label: string }) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const badges = useContext(ClaudeResetBadgeContext);
  const window = RESET_WINDOW_BY_ROW_ID[rowId];
  if (!badges || !window) return null;
  const grants = grantsClearing(badges.grants, window, now);
  if (!grants.length) return null;
  const expiryMs = parseIsoToMs(grants[0].endsAt);
  const title = t('quota_accounts.badge_label', {
    window: label,
    expiry:
      expiryMs === null
        ? t('claude_reset.expiry_unknown')
        : formatExactExpiry(expiryMs, now, i18n.resolvedLanguage),
  });
  return (
    <button
      type="button"
      className={styles.badge}
      title={title}
      aria-label={title}
      disabled={!badges.canConfirm(window)}
      onClick={() => badges.confirm(window)}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M2 4h12v2.5a1.5 1.5 0 0 0 0 3V12H2V9.5a1.5 1.5 0 0 0 0-3V4Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      </svg>
      {grants.reduce((sum, grant) => sum + grant.resetsLeft, 0)}
    </button>
  );
}
