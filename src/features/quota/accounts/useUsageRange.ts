import { useCallback, useState } from 'react';
import { readUsageRange, writeUsageRange, type UsageRange } from './usageBarModel';

/** One page-wide range choice, persisted in localStorage. */
export function useUsageRange(): [UsageRange, (range: UsageRange) => void] {
  const [range, setRange] = useState<UsageRange>(readUsageRange);
  const change = useCallback((next: UsageRange) => {
    setRange(next);
    writeUsageRange(next);
  }, []);
  return [range, change];
}
