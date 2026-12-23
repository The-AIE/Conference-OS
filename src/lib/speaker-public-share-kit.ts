/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import { peopleOnSession } from '@/lib/public-speaker-people';
import { findPublicSpeakerSessionUncached } from '@/lib/public-speaker-session';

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
 * stays eligible only after CFP ownership is already established.
 */
export function viewerPresentsPublicSession(
  session: {
    speakerName?: string | null;
    speakerClerkUserId?: string | null;
    speakers?: ReadonlyArray<{ name: string; clerkUserId?: string | null }> | null;
  },
  viewerId: string,
): boolean {
  const linkedIds = [
    session.speakerClerkUserId,
    ...peopleOnSession(session).map((person) => person.clerkUserId),
  ].filter((id): id is string => Boolean(id));
  if (linkedIds.length === 0) return true;
  return linkedIds.includes(viewerId);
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
  if (!viewerPresentsPublicSession(session, viewer.id)) return null;

  return publicSpeakerShareKitPath(session.event.slug, session.id);
}
