/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

const DAY = 24 * 60 * 60 * 1000;

export type InvitationState =
  | { state: 'inactive' }
  | { state: 'overdue'; deadline: Date }
  | { state: 'pending'; deadline: Date; reminder: 3 | 6 | null };

/** The clock starts on successful delivery to the provider, never on approval.
 * A late worker must not send both reminders together or send after expiry. */
export function speakerInvitationState(
  invitation: { sentAt: Date | null; status: string; submissionStatus: string },
  now: Date
): InvitationState {
  const { sentAt, status, submissionStatus } = invitation;
  if (
    submissionStatus !== 'ACCEPTED' ||
    !['SENT', 'DELIVERED', 'OPENED', 'CLICKED'].includes(status) ||
    !sentAt
  ) return { state: 'inactive' };

  const elapsed = now.getTime() - sentAt.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return { state: 'inactive' };
  const deadline = new Date(sentAt.getTime() + 7 * DAY);
  if (elapsed >= 7 * DAY) return { state: 'overdue', deadline };
  const day = Math.floor(elapsed / DAY);
  return { state: 'pending', deadline, reminder: day === 3 || day === 6 ? day : null };
}
