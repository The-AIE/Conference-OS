/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const DAY = 24 * 60 * 60 * 1000;

/** Seven days after a successful acceptance notice. Shared with the reminder scan. */
export const SPEAKER_INVITATION_RESPONSE_WINDOW_MS = 7 * DAY;

/** Talk-specific invitation page. The id is the CFP submission id. */
export function speakerResponsePath(submissionId: string): string {
  return `/speaker/respond/${encodeURIComponent(submissionId)}`;
}

/** Recover the submission id from an absolute or relative response link. */
export function submissionIdFromSpeakerResponseUrl(value: string): string | null {
  const match = /\/speaker\/respond\/([^/?#\s]+)/.exec(value);
  if (!match?.[1]) return null;
  try {
    const id = decodeURIComponent(match[1]);
    if (!id || id.includes('/') || id.includes('\\')) return null;
    return id;
  } catch {
    return null;
  }
}

export type InvitationState =
  | { state: 'inactive' }
  | { state: 'overdue'; deadline: Date }
  | { state: 'pending'; deadline: Date; reminder: 3 | 6 | null };

/** The seven-day window starts from a finite past sentAt, never from approval.
 * A post-send bounce rewrite does not erase the window and does not request another reminder.
 * A bounce with no successful send time stays inactive.
 * A late worker must not send both reminders together or send after expiry. */
export function speakerInvitationState(
  invitation: { sentAt: Date | null; status: string; submissionStatus: string },
  now: Date
): InvitationState {
  const { sentAt, status, submissionStatus } = invitation;
  const postSendBounce = status === 'BOUNCED';
  if (
    submissionStatus !== 'ACCEPTED' ||
    (!['SENT', 'DELIVERED', 'OPENED', 'CLICKED'].includes(status) && !postSendBounce) ||
    !sentAt
  ) return { state: 'inactive' };

  const elapsed = now.getTime() - sentAt.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return { state: 'inactive' };
  const deadline = new Date(sentAt.getTime() + SPEAKER_INVITATION_RESPONSE_WINDOW_MS);
  if (elapsed >= SPEAKER_INVITATION_RESPONSE_WINDOW_MS) return { state: 'overdue', deadline };
  const day = Math.floor(elapsed / DAY);
  return {
    state: 'pending',
    deadline,
    reminder: postSendBounce ? null : (day === 3 || day === 6 ? day : null),
  };
}
