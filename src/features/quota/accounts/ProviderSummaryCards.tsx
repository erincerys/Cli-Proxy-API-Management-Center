import { useTranslation } from 'react-i18next';
import { getTypeLabel } from '@/features/authFiles/constants';
import { normalizeAuthIndex } from '@/utils/authIndex';
import { resolvePluginDisplayProvider, type QuotaFileEntry } from '../logic';
import { resolveQuotaReading } from '../pool/normalize';
import { readResetGrantsForCard } from '../providers/claude/resetGrantReads';
import type { QuotaCardState } from '../providers';
import { formatExactExpiry } from '../resetSchedule';
import { BANKED_KINDS, buildProviderSummaries } from './summaryModel';
import { usageLevel } from './usageBarModel';
import styles from './Accounts.module.scss';

export interface ProviderSummaryCardsProps {
  entries: readonly QuotaFileEntry[];
  quotaFor: (entry: QuotaFileEntry) => QuotaCardState | undefined;
  now: number;
}

/** Claude grants from the cards' cache; this never reads upstream. */
const cachedGrants = (entry: QuotaFileEntry) => {
  const authIndex = normalizeAuthIndex(entry.file.auth_index ?? entry.file.authIndex);
  return authIndex ? (readResetGrantsForCard.restore(authIndex).status?.grants ?? []) : [];
};

export function ProviderSummaryCards({ entries, quotaFor, now }: ProviderSummaryCardsProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  // Claude and Codex cards may show stored numbers the quota store never fetched.
  const shown = (entry: QuotaFileEntry) => {
    const quota = quotaFor(entry);
    if (entry.type !== 'claude' && entry.type !== 'codex') return quota;
    const { windows } = resolveQuotaReading(entry, quota);
    return windows.length ? { ...quota, status: 'success', windows } : quota;
  };
  const pluginDisplayProvider = resolvePluginDisplayProvider(entries);
  const displayProvider = (provider: string) =>
    provider === 'plugin' ? pluginDisplayProvider : provider;
  const summaries = buildProviderSummaries(entries, shown, cachedGrants, now);
  if (!summaries.length) return null;

  return (
    <div className={styles.summaries}>
      {summaries.map((summary) => {
        const banked = BANKED_KINDS.filter((kind) => summary.banked[kind].count > 0);
        return (
          <section key={summary.provider} className={styles.summary}>
            <header className={styles.summaryHead}>
              <h3>{getTypeLabel(t, displayProvider(summary.provider))}</h3>
              <span>
                {summary.remaining === null
                  ? '--'
                  : t('quota_accounts.summary_left', {
                      percent: Math.round(summary.remaining),
                    })}
              </span>
            </header>
            <div className={styles.pieces}>
              {summary.accounts.map((account) => (
                <span
                  key={account.name}
                  className={styles.piece}
                  title={`${account.name.replace(/[^@\s]+@[^@\s]+/g, '••••')} · ${
                    account.remaining === null
                      ? t('quota_accounts.summary_unknown')
                      : t('quota_accounts.summary_left', {
                          percent: Math.round(account.remaining),
                        })
                  }`}
                >
                  {account.remaining !== null && (
                    <span
                      className={styles[usageLevel(100 - account.remaining)]}
                      style={{ width: `${account.remaining}%` }}
                    />
                  )}
                </span>
              ))}
            </div>
            <div className={styles.summaryLine}>
              {summary.soonestResetMs === null
                ? t('quota_accounts.summary_no_reset')
                : t('quota_accounts.summary_soonest', {
                    time: formatExactExpiry(summary.soonestResetMs, now, locale),
                  })}
            </div>
            {banked.length > 0 && (
              <ul className={styles.banked}>
                {banked.map((kind) => {
                  const group = summary.banked[kind];
                  return (
                    <li key={kind}>
                      <strong>
                        {t(`quota_accounts.banked_${kind}`)}: {group.count}
                      </strong>
                      {group.soonestExpiryMs !== null &&
                        ` · ${t('quota_accounts.banked_expires', {
                          time: formatExactExpiry(group.soonestExpiryMs, now, locale),
                        })}`}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
