/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { strictSpeakerNameKey } from "@/lib/speaker-display";

/**
 * Bind a CFP talk to a Session only when the stored link, event, title, and
 * presenter still agree. A same-event mislink, a presenter replacement, or a
 * reused session id fails closed so logistics, slides, and invitation side
 * effects cannot cross talk or presenter boundaries.
 */

export type TalkIdentity = {
  eventId: string;
  sessionId?: string | null;
  talkTitle?: string | null;
  firstName: string;
  lastName: string;
  clerkUserId: string | null;
};

export type SessionIdentity = {
  id?: string;
  eventId: string;
  title?: string | null;
  speakerName: string | null;
  speakerClerkUserId: string | null;
};

export function talkPresenterName(
  talk: Pick<TalkIdentity, "firstName" | "lastName">,
): string {
  return `${talk.firstName} ${talk.lastName}`.trim();
}

function normalizeTalkTitle(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * True only when `session` is this talk's current presenter on the same event.
 * Matching account links survive an organizer rename. A different linked
 * account, a different strict speaker name, a mismatched stored link, a
 * different talk title, or a cross-event session is unbound.
 */
export function sessionBoundToTalk(
  talk: TalkIdentity,
  session: SessionIdentity | null | undefined,
): boolean {
  if (!session) return false;
  if (talk.sessionId && session.id && talk.sessionId !== session.id) {
    return false;
  }
  if (session.eventId !== talk.eventId) return false;

  const talkTitle = normalizeTalkTitle(talk.talkTitle);
  const sessionTitle = normalizeTalkTitle(session.title);
  if (talkTitle && sessionTitle && talkTitle !== sessionTitle) return false;

  const talkAccount = talk.clerkUserId;
  const sessionAccount = session.speakerClerkUserId;
  if (talkAccount && sessionAccount && talkAccount !== sessionAccount) {
    return false;
  }
  if (talkAccount && sessionAccount && talkAccount === sessionAccount) {
    return true;
  }

  const talkKey = strictSpeakerNameKey(talkPresenterName(talk));
  const sessionKey = strictSpeakerNameKey(session.speakerName);
  if (!sessionKey) {
    return !sessionAccount || sessionAccount === talkAccount;
  }
  return Boolean(talkKey) && sessionKey === talkKey;
}

/** The session when it is bound to this talk; otherwise null. */
export function boundTalkSession<T extends SessionIdentity>(
  talk: TalkIdentity,
  session: T | null | undefined,
): T | null {
  return sessionBoundToTalk(talk, session) ? (session as T) : null;
}

/**
 * A linked session that no longer belongs to this talk is unresolved. Callers
 * must not treat that missing bind as proof of a solo invitation.
 */
export function linkedSessionUnresolved(
  talk: TalkIdentity,
  session: SessionIdentity | null | undefined,
  actorId?: string | null,
): boolean {
  if (!session) return false;
  return !sessionBoundToTalk(
    { ...talk, clerkUserId: talk.clerkUserId ?? actorId ?? null },
    session,
  );
}
