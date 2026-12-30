/** Announced Codex resets. The feed is third-party text: treat it as untrusted. */
import type { CompanionAnnouncement } from '@/services/api/quotaCompanion';
import { DAY } from './model';

export interface AnnouncedReset {
  at: number;
  title: string;
  /** Present only for http(s) addresses. */
  url: string | null;
}

export function safeLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Upcoming announcements and those of the last week, soonest first. */
export function announcedResets(
  raw: readonly CompanionAnnouncement[] | undefined,
  now: number
): AnnouncedReset[] {
  return (raw ?? [])
    .flatMap((item) => {
      const at = Date.parse(item.at);
      if (!Number.isFinite(at) || at < now - 7 * DAY) return [];
      return [{ at, title: item.title, url: safeLink(item.url) }];
    })
    .sort((a, b) => a.at - b.at);
}
