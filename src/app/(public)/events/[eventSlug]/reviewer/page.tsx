/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import { prisma } from '@/lib/db';
import { serializeReviewScore, withSpeakerEdits } from '@/lib/cfp-edit-signal';
import { getEventCfpReviewerAccess } from '@/lib/cfp-reviewer-access';
import { ReviewerQueueClient } from '@/app/(public)/reviewer/reviewer-queue-client';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'CFP review queue',
  robots: { index: false, follow: false },
};

/**
 * Allow assigned reviewers to score through Clerk identity or an event-scoped invite session. Keep
 * approval decisions restricted to organizers.
 */
export default async function EventReviewerQueuePage({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true, timezone: true },
  });

  if (!event) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-3xl font-bold text-white">Event not found</h1>
        <p className="mt-4 text-gray-400">
          Check the link from your invitation email.
        </p>
      </div>
    );
  }

  const access = await getEventCfpReviewerAccess(event.id);
  if (!access) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-3xl font-bold text-white">Reviewer access required</h1>
        <p className="mt-4 text-gray-400">
          Open the magic link from your invitation email, or sign in with the
          email the organizer invited. Reviewers can score only; organizers
          accept or decline talks.
        </p>
        <p className="mt-6">
          <Link
            href={`/events/${event.slug}`}
            className="text-blue-400 hover:underline"
          >
            ← Event home
          </Link>
        </p>
      </div>
    );
  }

  const reviewerClerkId = access.clerkUserId;

  const submissions = await withSpeakerEdits(tx => tx.cfpSubmission.findMany({
    where: {
      eventId: event.id,
      status: {
        in: ['SUBMITTED', 'UNDER_REVIEW', 'WAITLISTED'],
      },
    },
    select: {
      id: true,
      eventId: true,
      talkTitle: true,
      talkAbstract: true,
      talkFormat: true,
      talkLevel: true,
      trackPreference: true,
      createdAt: true,
      recusals: {
        where: { reviewerClerkId, clearedAt: null },
        select: { clearedAt: true },
      },
      scores: {
        where: { reviewerClerkId },
        select: {
          id: true,
          createdAt: true,
          relevance: true,
          clarity: true,
          speakerCred: true,
          overall: true,
          notes: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  }));

  const queue = {
    eventId: event.id,
    eventName: event.name,
    eventSlug: event.slug,
    submissions: submissions.map((s) => ({
      id: s.id,
      talkTitle: s.talkTitle,
      talkAbstract: s.talkAbstract,
      talkFormat: s.talkFormat,
      talkLevel: s.talkLevel,
      trackPreference: s.trackPreference,
      createdAt: s.createdAt.toISOString(),
      speakerEdit: s.speakerEdit && { ...s.speakerEdit, timezone: event.timezone },
      recused: s.recusals.length > 0,
      scores: s.scores.map(serializeReviewScore),
    })),
  };

  const accessNote =
    access.role === 'admin'
      ? 'Admin access — scoring only from this queue.'
      : access.via === 'magic'
        ? 'Signed in via invitation link (event-scoped).'
        : 'Assigned reviewer — event-scoped scoring only.';

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-gray-400">CFP review</p>
          <h1 className="text-3xl font-bold text-white">{event.name}</h1>
          <p className="mt-1 text-sm text-gray-400">
            {accessNote} Accept/decline stays organizer-only.
          </p>
        </div>
        <Link
          href={`/events/${event.slug}`}
          className="text-sm text-blue-400 hover:underline"
        >
          Event home
        </Link>
      </div>
      <ReviewerQueueClient queues={[queue]} />
    </div>
  );
}
