/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { serializeReviewScore, withSpeakerEdits } from '@/lib/cfp-edit-signal';
import { notFound } from 'next/navigation';
import { getCurrentUser, requireAdminOrDemoEvent } from '@/lib/auth';
import { ReviewQueueContent } from './review-content';

interface ReviewQueuePageProps {
  params: Promise<{
    slug: string;
  }>;
}

export default async function ReviewQueuePage({
  params,
}: ReviewQueuePageProps) {
  const { slug } = await params;
  // Admins (full) or demoMode visitors (read-only). External reviewers use
  // the public /reviewer portal; this organizer queue is admin/demo scoped.
  const access = await requireAdminOrDemoEvent(slug);
  const adminUser = access.mode === 'admin' ? await getCurrentUser() : null;
  const reviewerId = adminUser?.id ?? 'demo-readonly';

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, name: true, timezone: true },
  });

  if (!event) {
    notFound();
  }

  // Load only this reviewer's scores so the form can hydrate without
  // leaking other reviewers' notes (blind review) and without overwriting
  // prior scores on re-save with default 3s.
  const submissions = await withSpeakerEdits(tx => tx.cfpSubmission.findMany({
    where: { eventId: event.id },
    select: {
      id: true,
      talkTitle: true,
      talkAbstract: true,
      talkFormat: true,
      talkLevel: true,
      trackPreference: true,
      createdAt: true,
      recusals: {
        where: { reviewerClerkId: reviewerId, clearedAt: null },
        select: { clearedAt: true },
      },
      scores: {
        where: { reviewerClerkId: reviewerId },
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

  // Serialize dates for client component
  const serializedSubmissions = submissions.map(({ recusals, ...s }) => ({
    ...s,
    recused: recusals.length > 0,
    createdAt: s.createdAt.toISOString(),
    speakerEdit: s.speakerEdit && { ...s.speakerEdit, timezone: event.timezone },
    trackPreference: s.trackPreference ?? undefined,
    scores: s.scores.map(serializeReviewScore),
  }));

  return (
    <ReviewQueueContent
      slug={slug}
      eventId={event.id}
      submissions={serializedSubmissions}
    />
  );
}
