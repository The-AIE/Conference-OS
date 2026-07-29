/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Support case collision presence (#894).
 * DB heartbeat + polling — no websockets.
 */

export const PRESENCE_HEARTBEAT_MS = 20_000;
export const PRESENCE_STALE_MS = 60_000;
export const PRESENCE_POLL_MS = 15_000;

export type PresenceViewer = {
  clerkId: string;
  lastSeenAt: string;
  isReplying: boolean;
  label: string;
};

export function isPresenceFresh(
  lastSeenAt: Date | string,
  now = Date.now(),
): boolean {
  const t =
    typeof lastSeenAt === 'string'
      ? new Date(lastSeenAt).getTime()
      : lastSeenAt.getTime();
  return now - t <= PRESENCE_STALE_MS;
}

export function formatPresenceBanner(
  others: Array<{ label: string; isReplying: boolean }>,
): string | null {
  if (others.length === 0) return null;
  const replying = others.filter((o) => o.isReplying);
  if (replying.length === 1) {
    return `${replying[0].label} is replying…`;
  }
  if (replying.length > 1) {
    return `${replying.map((o) => o.label).join(', ')} are replying…`;
  }
  if (others.length === 1) {
    return `${others[0].label} is viewing`;
  }
  return `${others.map((o) => o.label).join(', ')} are viewing`;
}
