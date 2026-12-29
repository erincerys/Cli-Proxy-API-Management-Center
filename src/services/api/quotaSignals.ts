/** Optional passive quota headers supplied by compatible credential scanners. */
export interface PassiveQuotaWindow {
  id: string;
  labelKey: string;
  usedPercent: number;
  resetAtMs: number | null;
  periodHours: number;
}

/** Same ids and labels as the windows built from a fetched Codex payload. */
const codexWindowMeta = (periodHours: number) =>
  periodHours >= 720
    ? { id: 'monthly', labelKey: 'codex_quota.team_secondary_window' }
    : periodHours >= 168
      ? { id: 'weekly', labelKey: 'codex_quota.secondary_window' }
      : { id: 'five-hour', labelKey: 'codex_quota.primary_window' };

export function readPassiveQuotaWindows(quota: unknown, provider: string): PassiveQuotaWindow[] {
  if (!quota || typeof quota !== 'object' || !('signals' in quota)) return [];
  const signals = quota.signals;
  if (!signals || typeof signals !== 'object') return [];
  const fields = signals as Record<string, unknown>;
  const num = (key: string): number | null => {
    const value = fields[key];
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  const read = (
    meta: { id: string; labelKey: string },
    used: string,
    reset: string,
    periodHours: number,
    scale: number
  ): PassiveQuotaWindow | null => {
    const value = num(used);
    if (value === null) return null;
    const epoch = num(reset);
    return {
      ...meta,
      usedPercent: value * scale,
      resetAtMs: epoch && epoch > 0 ? epoch * 1000 : null,
      periodHours,
    };
  };
  const present = (windows: (PassiveQuotaWindow | null)[]) =>
    windows.filter((window): window is PassiveQuotaWindow => window !== null);

  if (provider === 'claude') {
    const definitions: [string, string, string, string, number, number][] = [
      [
        'five-hour',
        'claude_quota.five_hour',
        'anthropic-ratelimit-unified-5h-utilization',
        'anthropic-ratelimit-unified-5h-reset',
        5,
        100,
      ],
      [
        'seven-day',
        'claude_quota.seven_day',
        'anthropic-ratelimit-unified-7d-utilization',
        'anthropic-ratelimit-unified-7d-reset',
        168,
        100,
      ],
      [
        'seven-day-fable',
        'claude_quota.seven_day_fable',
        'anthropic-ratelimit-unified-7d_oi-utilization',
        'anthropic-ratelimit-unified-7d_oi-reset',
        168,
        100,
      ],
    ];
    return present(
      definitions.map(([id, labelKey, used, reset, periodHours, scale]) =>
        read({ id, labelKey }, used, reset, periodHours, scale)
      )
    );
  }

  if (provider !== 'codex') return [];

  const readCodex = (slot: 'primary' | 'secondary', fallbackHours: number) => {
    const minutes = num(`x-codex-${slot}-window-minutes`);
    const explicit = minutes !== null && minutes > 0;
    const periodHours = explicit ? minutes / 60 : fallbackHours;
    const window = read(
      codexWindowMeta(periodHours),
      `x-codex-${slot}-used-percent`,
      `x-codex-${slot}-reset-at`,
      periodHours,
      1
    );
    return window && { window, explicit };
  };
  const primary = readCodex('primary', 5);
  const secondary = readCodex('secondary', 168);
  if (primary && secondary && primary.window.id === secondary.window.id) {
    // A declared window length beats a fallback; between equals, primary wins.
    return [secondary.explicit && !primary.explicit ? secondary.window : primary.window];
  }
  return present([primary?.window ?? null, secondary?.window ?? null]);
}
