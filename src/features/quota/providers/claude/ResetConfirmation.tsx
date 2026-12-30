import { useTranslation } from 'react-i18next';
import { formatExactExpiry } from '../../resetSchedule';
import { RESET_WINDOW_LABEL_KEYS, type describeReset } from './resetEffects';

interface ResetConfirmationProps {
  lead: string;
  effects: ReturnType<typeof describeReset>;
  /** True for a retry: the earlier claim may already have spent, so counts are unknown. */
  retry: boolean;
  nowMs: number;
}

/** Body of the shared confirmation dialog: what clears, what stays, what is left. */
export function ResetConfirmation({ lead, effects, retry, nowMs }: ResetConfirmationProps) {
  const { t, i18n } = useTranslation();
  const list = (items: string[]) =>
    items.length ? items.join(', ') : t('quota_accounts.confirm_none');
  const lines: [string, string][] = [
    [
      t('quota_accounts.confirm_clears'),
      effects.clears?.length
        ? list(effects.clears.map((window) => t(RESET_WINDOW_LABEL_KEYS[window])))
        : t('quota_accounts.confirm_unknown'),
    ],
    [
      t('quota_accounts.confirm_stays'),
      list(effects.staysLimited.map((w) => (w.labelKey ? t(w.labelKey) : w.label))),
    ],
    [
      t('quota_accounts.confirm_left'),
      retry || effects.leftTotal === null
        ? t('quota_accounts.confirm_unknown')
        : t('quota_accounts.confirm_left_value', {
            grant: effects.leftInGrant,
            total: effects.leftTotal,
          }),
    ],
  ];
  if (effects.expiresAtMs !== null) {
    lines.push([
      t('quota_accounts.confirm_expires'),
      formatExactExpiry(effects.expiresAtMs, nowMs, i18n.resolvedLanguage),
    ]);
  }
  return (
    <>
      <p>{lead}</p>
      <dl>
        {lines.map(([term, value]) => (
          <div key={term}>
            <dt>
              <strong>{term}</strong>
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
