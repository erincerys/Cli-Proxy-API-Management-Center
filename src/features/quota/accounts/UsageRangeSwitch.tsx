import { useTranslation } from 'react-i18next';
import { USAGE_RANGES, type UsageRange } from './usageBarModel';
import styles from './Accounts.module.scss';

export interface UsageRangeSwitchProps {
  range: UsageRange;
  onChange: (range: UsageRange) => void;
}

export function UsageRangeSwitch({ range, onChange }: UsageRangeSwitchProps) {
  const { t } = useTranslation();
  return (
    <div className={styles.ranges} role="group" aria-label={t('quota_accounts.range_label')}>
      {USAGE_RANGES.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === range}
          onClick={() => onChange(option)}
        >
          {t(`quota_accounts.range_${option}`)}
        </button>
      ))}
    </div>
  );
}
