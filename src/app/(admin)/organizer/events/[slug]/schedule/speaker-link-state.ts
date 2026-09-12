/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001 round 2: the schedule builder keeps sessions in client state, so a
 * Link or Unlink in the session modal must update that state. Otherwise
 * closing and reopening the modal without saving shows the old link status.
 * Returns the same object when the session isn't the one that changed.
 */
export function withSpeakerAccountLink<
  T extends { id: string; speakerClerkUserId?: string | null },
>(session: T, sessionId: string, clerkUserId: string | null): T {
  return session.id === sessionId ? { ...session, speakerClerkUserId: clerkUserId } : session;
}

/**
 * #2001 round 3: the linked account the session modal shows, read from the
 * builder's session list rather than the modal's own `session` object. A Link
 * or Unlink updates only the list, so the modal's form draft is never
 * re-initialized. Falls back to the modal's session when the list no longer
 * has it; undefined when no session is open.
 */
export function modalSpeakerAccountId(
  sessions: readonly { id: string; speakerClerkUserId?: string | null }[],
  modalSession: { id: string; speakerClerkUserId?: string | null } | undefined,
): string | null | undefined {
  if (!modalSession) return undefined;
  const listed = sessions.find((session) => session.id === modalSession.id);
  return (listed ?? modalSession).speakerClerkUserId ?? null;
}
