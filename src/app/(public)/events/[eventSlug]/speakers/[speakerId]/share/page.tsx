/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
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

interface Props {
  params: Promise<{ eventSlug: string; speakerId: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug, speakerId } = await params;

  const session = await prisma.session.findUnique({
    where: { id: speakerId, isPublished: true },
    select: {
      title: true,
      speakerName: true,
      event: { select: { name: true } },
    },
  });

  if (!session) return { title: 'Speaker Kit' };

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://conference-os-vercel.vercel.app';
  const cardUrl = `${baseUrl}/api/og/speaker-card?sessionId=${speakerId}`;

  return {
    title: `${session.speakerName ?? 'Speaker'} — ${session.event.name}`,
    description: `${session.speakerName} is speaking at ${session.event.name}: "${session.title}"`,
    openGraph: {
      title: `${session.speakerName} is speaking at ${session.event.name}`,
      description: session.title,
      images: [{ url: cardUrl, width: 1200, height: 630, alt: `${session.speakerName} speaker card` }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${session.speakerName} is speaking at ${session.event.name}`,
      description: session.title,
      images: [cardUrl],
    },
  };
}

export default async function SpeakerSharePage({ params }: Props) {
  const { eventSlug, speakerId } = await params;

  const session = await prisma.session.findUnique({
    where: { id: speakerId, isPublished: true },
    select: {
      id: true,
      title: true,
      sessionType: true,
      speakerName: true,
      speakerXHandle: true,
      startTime: true,
      event: { select: { name: true, slug: true, hashtag: true, xHandle: true } },
    },
  });

  if (!session) notFound();

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://conference-os-vercel.vercel.app';
  const cardUrl = `${baseUrl}/api/og/speaker-card?sessionId=${session.id}`;
  const eventUrl = baseUrl;
  const scheduleUrl = `${baseUrl}/events/${eventSlug}/schedule`;

  const hashtag = session.event.hashtag ? `#${session.event.hashtag}` : '';
  const eventHandle = session.event.xHandle ? `@${session.event.xHandle}` : session.event.name;
  const speakerHandle = session.speakerXHandle ? `@${session.speakerXHandle}` : (session.speakerName ?? 'I');

  const twitterText = [
    `${speakerHandle === 'I' ? "I'm" : `${speakerHandle} is`} speaking at ${eventHandle}!`,
    ``,
    `"${session.title}"`,
    ``,
    scheduleUrl,
    hashtag,
  ]
    .filter(Boolean)
    .join('\n')
    .trim();

  const linkedinText = [
    `Excited to be speaking at ${session.event.name}!`,
    ``,
    `My session: "${session.title}"`,
    ``,
    `Check out the full schedule: ${scheduleUrl}`,
    hashtag,
  ]
    .filter(Boolean)
    .join('\n')
    .trim();

  return (
    <ShareKitClient
      sessionId={session.id}
      eventSlug={eventSlug}
      speakerName={session.speakerName ?? 'Speaker'}
      talkTitle={session.title}
      eventName={session.event.name}
      eventUrl={eventUrl}
      cardImageUrl={cardUrl}
      twitterText={twitterText}
      linkedinText={linkedinText}
    />
  );
}
