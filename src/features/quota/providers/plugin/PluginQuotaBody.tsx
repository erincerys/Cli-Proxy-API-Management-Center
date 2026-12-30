import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import { formatRelativeInstant } from '@/utils/quota';
import type { PluginQuotaMetric, PluginQuotaState } from '@/types';
import { QuotaMeter } from '../../components/QuotaMeter';
import { QuotaResetLabel } from '../../components/QuotaResetLabel';
import type { QuotaBodyProps } from '../../types';

const formatBucketLabel = (label: string, id: string): string => {
  const key = (label || id).trim().toLowerCase();
  if (key === 'rolling') return '5-hour limit';
  if (key === 'weekly') return 'Weekly limit';
  if (key === 'monthly') return 'Monthly limit';
  return label || id;
};

const parseResetMs = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
};

const formatAbsoluteReset = (ms: number, locale?: string): string => {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${mm}/${dd}, ${time}`;
};

const formatGroupTitle = (label: string, id: string): string => {
  const raw = (label || id).trim();
  if (raw.toLowerCase() === 'opencode go') return 'OpenCode Go';
  return raw;
};

const formatMetric = (metric: PluginQuotaMetric): string => {
  const value =
    metric.format === 'currency' && metric.currency
      ? new Intl.NumberFormat(undefined, { style: 'currency', currency: metric.currency }).format(metric.value)
      : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(metric.value);
  return metric.unit ? `${value} ${metric.unit}` : value;
};

export function PluginQuotaBody({ quota, classes }: QuotaBodyProps<PluginQuotaState>) {
  const { t, i18n } = useTranslation();
  const now = useNow();
  const plan = quota.subscription?.tierName || quota.subscription?.plan || quota.subscription?.tierId;

  return (
    <>
      {(plan || quota.summary.length > 0) && (
        <div className={classes.codexPlan}>
          {plan && (
            <span className={classes.codexPlanItem}>
              <span className={classes.codexPlanLabel}>{t('plugin_quota.plan_label')}</span>
              <span className={classes.codexPlanValue}>{plan}</span>
            </span>
          )}
          {quota.summary.map((metric) => (
            <span key={metric.key} className={classes.codexPlanItem}>
              <span className={classes.codexPlanLabel}>{metric.label}</span>
              <span className={classes.codexPlanValue}>{formatMetric(metric)}</span>
            </span>
          ))}
        </div>
      )}
      {!plan && quota.summary.length === 0 && quota.groups.length === 0 ? (
        <div className={classes.quotaMessage}>{t('plugin_quota.empty_data')}</div>
      ) : (
        quota.groups.map((group) => (
          <div key={group.id} className={classes.antigravityQuotaGroup}>
            <div className={classes.antigravityQuotaGroupHeader}>
              <span className={classes.antigravityQuotaGroupTitle}>
                {formatGroupTitle(group.label, group.id)}
              </span>
              {group.description && (
                <span className={classes.antigravityQuotaGroupDescription}>{group.description}</span>
              )}
            </div>
            {group.buckets.map((bucket, index) => {
              const percent = Math.round(Math.max(0, Math.min(1, bucket.remainingFraction)) * 100);
              const resetMs = parseResetMs(bucket.resetTime);
              const resetDisplay =
                resetMs !== undefined
                  ? {
                      absolute: formatAbsoluteReset(resetMs, i18n.resolvedLanguage),
                      relative: formatRelativeInstant(resetMs, now, i18n.resolvedLanguage),
                    }
                  : { absolute: bucket.resetTime || '-', relative: '' };
              return (
                <div key={bucket.id} className={classes.quotaRow}>
                  <div className={classes.quotaRowHeader}>
                    <span className={classes.quotaModel} title={bucket.description}>
                      {formatBucketLabel(bucket.label, bucket.id)}
                    </span>
                    <div className={classes.quotaMeta}>
                      <span className={classes.quotaPercent}>{percent}%</span>
                      <QuotaResetLabel display={resetDisplay} classes={classes} />
                    </div>
                  </div>
                  <QuotaMeter percent={percent} classes={classes} index={index} />
                </div>
              );
            })}
          </div>
        ))
      )}
    </>
  );
}
