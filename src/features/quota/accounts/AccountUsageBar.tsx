import { normalizeAuthIndex } from '@/utils/authIndex';
import type { CompanionValueEntry } from '@/services/api/quotaCompanion';
import type { QuotaFileEntry } from '../logic';
import { UsageBar } from './UsageBar';
import { useAccountHistory } from './useAccountHistory';
import type { UsageRange } from './usageBarModel';

export interface AccountUsageBarProps {
  entry: QuotaFileEntry;
  range: UsageRange;
  values?: readonly CompanionValueEntry[];
  /** False when the Quota Companion plugin is unavailable: nothing is rendered. */
  enabled: boolean;
}

export function AccountUsageBar({ entry, range, values, enabled }: AccountUsageBarProps) {
  const authIndex = normalizeAuthIndex(entry.file.auth_index ?? entry.file.authIndex);
  const cycles = useAccountHistory(authIndex, enabled);
  if (!cycles) return null;
  return <UsageBar cycles={cycles} range={range} provider={entry.type} values={values} />;
}
