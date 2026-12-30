/**
 * `08-13 14:30 · in 11 days` — the absolute instant plus its countdown.
 *
 * Shared by every provider body so the two halves can never drift apart in
 * markup or spacing. The separator lives in CSS (`.quotaResetRelative::before`)
 * rather than here, so the relative half stays independently styleable.
 */

import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import type { ResetDisplay } from '@/utils/quota';
import { formatExactExpiry } from '../resetSchedule';
import type { QuotaClassMap } from '../types';

export interface QuotaResetLabelProps {
  display: ResetDisplay;
  classes: QuotaClassMap;
  /** True on the row that recovers first for this credential. */
  soon?: boolean;
}

export function QuotaResetLabel({ display, classes, soon = false }: QuotaResetLabelProps) {
  return (
    <>
      <span className={classes.quotaReset}>{display.absolute}</span>
      {display.relative && (
        <span
          className={
            soon
              ? `${classes.quotaResetRelative} ${classes.quotaResetRelativeSoon}`
              : classes.quotaResetRelative
          }
        >
          {display.relative}
        </span>
      )}
    </>
  );
}

/** Expiry of a banked reset: `Mon, Jan 4, 22:24, in 12d`. */
export function ExpiryLabel({ atMs, classes }: { atMs: number; classes: QuotaClassMap }) {
  const { i18n } = useTranslation();
  const now = useNow();
  return (
    <time className={classes.quotaReset} dateTime={new Date(atMs).toISOString()}>
      {formatExactExpiry(atMs, now, i18n.resolvedLanguage)}
    </time>
  );
}
