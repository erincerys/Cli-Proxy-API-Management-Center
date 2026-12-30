import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import type { CompanionHistoryCycle, CompanionValueEntry } from '@/services/api/quotaCompanion';
import { buildUsageBar, type UsageRange, type UsageSegment } from './usageBarModel';
import styles from './Accounts.module.scss';

export interface UsageBarProps {
  /** History of one account. */
  cycles: readonly CompanionHistoryCycle[];
  range: UsageRange;
  provider: string;
  values?: readonly CompanionValueEntry[];
  nowMs?: number;
}

export function UsageBar({ cycles, range, provider, values, nowMs }: UsageBarProps) {
  const { t, i18n } = useTranslation();
  const tick = useNow();
  const now = nowMs ?? tick;
  const locale = i18n.resolvedLanguage;
  const { segments } = buildUsageBar({ cycles, range, nowMs: now, provider, values });
  const time = new Intl.DateTimeFormat(
    locale,
    range === '1d'
      ? { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { weekday: 'short', month: 'short', day: 'numeric' }
  );
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });

  const describe = (segment: UsageSegment) =>
    [
      range === '1d'
        ? `${time.format(segment.startMs)} – ${time.format(segment.endMs)}`
        : time.format(segment.startMs),
      t(range === '1d' ? 'quota_accounts.usage_peak' : 'quota_accounts.usage_spent', {
        percent: segment.percent,
      }),
      segment.usd === null ? '' : money.format(segment.usd),
      segment.running ? t('quota_accounts.usage_running') : '',
    ]
      .filter(Boolean)
      .join(' · ');

  if (!segments.length) {
    return <div className={styles.usageEmpty}>{t('quota_accounts.usage_empty')}</div>;
  }

  return (
    <div className={styles.usage} role="group" aria-label={t('quota_accounts.usage_label')}>
      {segments.map((segment) => {
        const text = describe(segment);
        const center = segment.left + segment.width / 2;
        return (
          <span
            key={segment.key}
            className={`${styles.segment} ${styles[segment.level] ?? ''}`}
            style={{ left: `${segment.left * 100}%`, width: `${segment.width * 100}%` }}
            tabIndex={0}
            role="img"
            aria-label={text}
          >
            <span
              className={`${styles.tooltip} ${
                center < 0.33 ? styles.tooltipStart : center > 0.67 ? styles.tooltipEnd : ''
              }`}
              aria-hidden="true"
            >
              {text}
            </span>
          </span>
        );
      })}
    </div>
  );
}
