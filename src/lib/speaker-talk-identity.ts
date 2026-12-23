/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { strictSpeakerNameKey } from "@/lib/speaker-display";

/**
 * Bind a CFP talk to a Session only when both belong to the same event and the
 * session still names this talk's presenter. A same-event mislink, a presenter
 * replacement, or a reused session id fails closed so logistics, slides, and
 * invitation side effects cannot cross talk or presenter boundaries.
 */

export type TalkIdentity = {
  eventId: string;
  firstName: string;
  lastName: string;
  clerkUserId: string | null;
};

export type SessionIdentity = {
  eventId: string;
  speakerName: string | null;
  speakerClerkUserId: string | null;
};

export function talkPresenterName(
  talk: Pick<TalkIdentity, "firstName" | "lastName">,
): string {
  return `${talk.firstName} ${talk.lastName}`.trim();
}

/**
 * True only when `session` is this talk's current presenter on the same event.
 * Matching account links survive an organizer rename. A different linked
 * account, a different strict speaker name, or a cross-event session is unbound.
 */
export function sessionBoundToTalk(
  talk: TalkIdentity,
  session: SessionIdentity | null | undefined,
): boolean {
  if (!session) return false;
  if (session.eventId !== talk.eventId) return false;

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
