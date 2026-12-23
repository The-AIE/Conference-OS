/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Update the builder's session state after linking so closing and reopening the modal shows current
 * ownership. Preserve the original object for sessions that did not change.
 */
export function withSpeakerAccountLink<
  T extends { id: string; speakerClerkUserId?: string | null },
>(session: T, sessionId: string, clerkUserId: string | null): T {
  return session.id === sessionId ? { ...session, speakerClerkUserId: clerkUserId } : session;
}

/**
 * Read link status from the builder's session list without replacing the modal session that owns
 * its form draft. Fall back to the modal's saved value when missing from the list, or undefined
 * when no session is open.
 */
export function modalSpeakerAccountId(
  sessions: readonly { id: string; speakerClerkUserId?: string | null }[],
  modalSession: { id: string; speakerClerkUserId?: string | null } | undefined,
): string | null | undefined {
  if (!modalSession) return undefined;
  const listed = sessions.find((session) => session.id === modalSession.id);
  return (listed ?? modalSession).speakerClerkUserId ?? null;
}
