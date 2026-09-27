/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Recording-backed events: a past virtual event whose whole point is one
 * YouTube recording (the All Things AI (Live) lunch and learns and workshops
 * ingested by /api/meetup/recordings-sync — see src/lib/meetup-recordings).
 *
 * Pure and client-safe (no Prisma): the events directory and the public event
 * page both call `recordingYoutubeId` so they agree on which events get the
 * recording presentation (Watch CTA, embedded player) instead of the
 * conference landing page.
 */

/** YouTube ids are always 11 chars of [A-Za-z0-9_-]. */
export const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export function isYoutubeId(value: unknown): value is string {
  return typeof value === 'string' && YOUTUBE_ID_PATTERN.test(value);
}

export function youtubeWatchUrl(youtubeId: string): string {
  return `https://www.youtube.com/watch?v=${youtubeId}`;
}

/** Same thumbnail the recap/virtual-session embeds use (CSP allows i.ytimg.com). */
export function youtubeThumbnailUrl(youtubeId: string): string {
  return `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`;
}

export type RecordingEventInput = {
  status: string;
  /** Total sessions on the event (published or not). */
  sessionCount: number;
  /** Published sessions that carry a recording. */
  sessions: ReadonlyArray<{
    virtualSession?: { youtubeVideoId?: string | null } | null;
  }>;
};

/**
 * The YouTube id when this event is a single-recording past event, else null.
 *
 * All three must hold: the event is COMPLETED, it has exactly one session, and
 * that session's VirtualSession carries a valid youtubeVideoId. A conference
 * with a hundred recorded talks never qualifies (its archive card keeps the
 * "Watch replays" → /recap path), and neither does an upcoming event.
 */
export function recordingYoutubeId(input: RecordingEventInput): string | null {
  if (input.status !== 'COMPLETED') return null;
  if (input.sessionCount !== 1) return null;
  const id = input.sessions[0]?.virtualSession?.youtubeVideoId?.trim();
  return isYoutubeId(id) ? id : null;
}

/** "Sep 15, 2026" for a single-day event, "Sep 15, 2026 – Sep 16, 2026" otherwise. */
export function formatCardDateRange(
  start: Date,
  end: Date,
  format: (date: Date, pattern: string) => string
): string {
  const a = format(start, 'MMM d, yyyy');
  const b = format(end, 'MMM d, yyyy');
  return a === b ? a : `${a} – ${b}`;
}
