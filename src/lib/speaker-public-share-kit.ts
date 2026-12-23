/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import { peopleOnSession } from '@/lib/public-speaker-people';
import { findPublicSpeakerSessionUncached } from '@/lib/public-speaker-session';
import { publicSpeakerNameKey } from '@/lib/speaker-display';

export type SpeakerShareKitViewer = {
  id: string;
  email?: string | null;
  /** Present for privileged viewers; public kit links ignore staff role. */
  role?: string | null;
};

export type SpeakerShareKitTalk = {
  status: string;
  clerkUserId?: string | null;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  sessionId?: string | null;
  eventSlug: string;
};

function emailsMatch(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = left?.trim().toLowerCase() ?? '';
  const b = right?.trim().toLowerCase() ?? '';
  return a.length > 0 && a === b;
}

function talkPresenterName(
  talk: Pick<SpeakerShareKitTalk, 'firstName' | 'lastName'>,
): string {
  return `${talk.firstName ?? ''} ${talk.lastName ?? ''}`.trim();
}

/** The signed-in viewer owns this CFP talk. Staff role is not ownership. */
export function viewerOwnsSpeakerTalk(
  viewer: SpeakerShareKitViewer,
  talk: Pick<SpeakerShareKitTalk, 'clerkUserId' | 'email'>,
): boolean {
  if (talk.clerkUserId) return talk.clerkUserId === viewer.id;
  return emailsMatch(talk.email, viewer.email);
}

/**
 * Linked session accounts must include the viewer. An unlinked public session
 * is eligible only when the CFP presenter name still matches a current person
 * on that session, so a replaced former presenter cannot keep the kit link.
 */
export function viewerPresentsPublicSession(
  session: {
    speakerName?: string | null;
    speakerClerkUserId?: string | null;
    speakers?: ReadonlyArray<{ name: string; clerkUserId?: string | null }> | null;
  },
  viewerId: string,
  talkName: string,
): boolean {
  const people = peopleOnSession(session);
  const linkedIds = [
    session.speakerClerkUserId,
    ...people.map((person) => person.clerkUserId),
  ].filter((id): id is string => Boolean(id));
  if (linkedIds.length > 0) return linkedIds.includes(viewerId);

  const talkKey = publicSpeakerNameKey(talkName);
  if (!talkKey) return false;
  return people.some((person) => publicSpeakerNameKey(person.name) === talkKey);
}

export function publicSpeakerShareKitPath(eventSlug: string, sessionId: string): string {
  return `/events/${eventSlug}/speakers/${sessionId}/share`;
}

/**
 * Offer a public share-kit path only when the viewer presents a confirmed talk
 * whose session is returned by the real public session lookup. Private events,
 * draft schedules, unpublished sessions, and mismatched presenters stay hidden
 * even when the viewer is an admin or organizer.
 */
export async function resolvePublicSpeakerShareKitHref(
  viewer: SpeakerShareKitViewer,
  talk: SpeakerShareKitTalk,
): Promise<string | null> {
  if (talk.status !== 'CONFIRMED') return null;
  if (!talk.sessionId || !talk.eventSlug) return null;
  if (!viewerOwnsSpeakerTalk(viewer, talk)) return null;

  const session = await findPublicSpeakerSessionUncached(talk.eventSlug, talk.sessionId);
  if (!session) return null;
  if (session.id !== talk.sessionId || session.event.slug !== talk.eventSlug) return null;
  if (!viewerPresentsPublicSession(session, viewer.id, talkPresenterName(talk))) {
    return null;
  }

  return publicSpeakerShareKitPath(session.event.slug, session.id);
}
