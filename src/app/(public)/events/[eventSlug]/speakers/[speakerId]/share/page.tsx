/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { eventAccessCookieName } from '@/lib/event-access/cookie';
import { findAccessibleSpeakerSessionUncached } from '@/lib/public-speaker-session';
import {
  buildSpeakerShareUrls,
  configuredPublicOrigin,
  formatEventDate,
  normalizeHashtag,
  normalizeXHandle,
} from '@/lib/speaker-share';
import ShareKitClient from './share-kit-client';

/**
 * /events/[eventSlug]/speakers/[speakerId]/share
 *
 * `speakerId` is a Session.id — the speaker is identified by their session,
 * which is the schema-free approach (no separate Speaker model required).
 *
 * Generates per-speaker OG meta tags so the card image appears when the
 * page URL is shared on social.
 */

const findSpeakerSessionForViewer = cache(async (eventSlug: string, sessionId: string) => {
  const token = (await cookies()).get(eventAccessCookieName(eventSlug))?.value;
  return findAccessibleSpeakerSessionUncached(eventSlug, sessionId, token);
});

interface Props {
  params: Promise<{ eventSlug: string; speakerId: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { eventSlug, speakerId } = await params;
  const session = await findSpeakerSessionForViewer(eventSlug, speakerId);

  if (!session) return { title: 'Speaker Kit' };

  const origin = configuredPublicOrigin(process.env.NEXT_PUBLIC_APP_URL);
  const urls = buildSpeakerShareUrls(origin, session.event.slug, session.id);
  const speakerName = session.speakerName ?? 'Speaker';

  const metadata: Metadata = {
    title: `${speakerName} — ${session.event.name}`,
    description: `${speakerName} is speaking at ${session.event.name}: "${session.title}"`,
    openGraph: {
      title: `${speakerName} is speaking at ${session.event.name}`,
      description: session.title,
    },
    twitter: {
      card: 'summary_large_image',
      title: `${speakerName} is speaking at ${session.event.name}`,
      description: session.title,
    },
  };

  if (origin) {
    metadata.alternates = { canonical: urls.canonicalSession };
    metadata.openGraph = {
      ...metadata.openGraph,
      images: [{ url: urls.cardImage, width: 1200, height: 630, alt: `${speakerName} speaker card` }],
    };
    metadata.twitter = { ...metadata.twitter, images: [urls.cardImage] };
  }

  return metadata;
}

export default async function SpeakerSharePage({ params }: Props) {
  const { eventSlug, speakerId } = await params;
  const session = await findSpeakerSessionForViewer(eventSlug, speakerId);

  if (!session) notFound();

  const origin = configuredPublicOrigin(process.env.NEXT_PUBLIC_APP_URL);
  const urls = buildSpeakerShareUrls(origin, session.event.slug, session.id);
  const hashtag = normalizeHashtag(session.event.hashtag);
  const eventHandle = normalizeXHandle(session.event.xHandle) ?? session.event.name;
  const speakerHandle = normalizeXHandle(session.speakerXHandle);
  const speakerName = session.speakerName ?? 'Speaker';
  const eventDate = formatEventDate(session.startTime, session.event.timezone);

  const twitterText = [
    `${speakerHandle ? `${speakerHandle} is` : "I'm"} speaking at ${eventHandle}!`,
    ``,
    `"${session.title}"`,
    eventDate,
    ``,
    urls.x,
    hashtag,
  ]
    .filter(Boolean)
    .join('\n')
    .trim();

  const linkedinText = [
    `Excited to be speaking at ${session.event.name}!`,
    ``,
    `My session: "${session.title}"`,
    eventDate,
    ``,
    `Session details: ${urls.linkedin}`,
    hashtag,
  ]
    .filter(Boolean)
    .join('\n')
    .trim();

  return (
    <ShareKitClient
      sessionId={session.id}
      speakerName={speakerName}
      talkTitle={session.title}
      eventName={session.event.name}
      eventDate={eventDate}
      canonicalSessionUrl={urls.canonicalSession}
      cardImageUrl={urls.cardImage}
      linkedInShareUrl={urls.linkedin}
      directShareUrl={urls.direct}
      embedShareUrl={urls.embed}
      twitterText={twitterText}
      linkedinText={linkedinText}
    />
  );
}
