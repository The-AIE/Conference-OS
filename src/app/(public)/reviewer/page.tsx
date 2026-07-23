/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { getCurrentUser, isClerkConfigured, requireAuth } from '@/lib/auth';
import { buildSignInUrl } from '@/lib/auth-redirect';
import { ReviewerQueueClient } from './reviewer-queue-client';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Reviewer Portal',
  robots: { index: false, follow: false },
};

/**
 * Public reviewer portal: event-assigned CfpReviewers (and admins) see the
 * scoring queue. Access is fail-closed; assignment is by clerkUserId or
 * verified email with auto-link on first match.
 */
export default async function ReviewerPage() {
  if (!isClerkConfigured) {
    redirect('/setup-required');
  }

  await requireAuth('/reviewer');
  const user = await getCurrentUser();
  if (!user) {
    redirect(buildSignInUrl('/reviewer'));
  }

  const isAdmin = user.role === 'admin';
  const verifiedEmail = user.email?.trim().toLowerCase();

  // Resolve assignment rows for this user (non-REMOVED). Auto-link INVITED
  // rows matched by verified email on first portal visit.
  const orFilters: Array<
    { clerkUserId: string } | { email: { equals: string; mode: 'insensitive' } }
  > = [{ clerkUserId: user.id }];
  if (verifiedEmail) {
    orFilters.push({
      email: { equals: verifiedEmail, mode: 'insensitive' },
    });
  }

  const assignmentRows = await prisma.cfpReviewer.findMany({
    where: {
      status: { not: 'REMOVED' },
      OR: orFilters,
    },
    select: {
      id: true,
      eventId: true,
      clerkUserId: true,
      status: true,
      event: { select: { id: true, name: true, slug: true } },
    },
  });

  // Auto-link unlinked INVITED (or stale) rows.
  for (const row of assignmentRows) {
    if (row.clerkUserId !== user.id || row.status !== 'ACTIVE') {
      try {
        await prisma.cfpReviewer.update({
          where: { id: row.id },
          data: { clerkUserId: user.id, status: 'ACTIVE' },
        });
      } catch {
        // Non-fatal; scoring gate will retry link.
      }
    }
  }

  // Admins without explicit assignments can still open the portal empty, or
  // we could load all open CFP events — keep empty unless assigned to avoid
  // leaking every event's proposals. Organizers score from /organizer/.../cfp/review.
  const eventIds = [...new Set(assignmentRows.map((r) => r.eventId))];

  if (eventIds.length === 0 && !isAdmin) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-3xl font-bold text-white">Reviewer Portal</h1>
        <p className="mt-4 text-gray-400">
          You are signed in, but you have not been invited as a CFP reviewer
          for any event yet. Ask an organizer to add your email under CFP →
          Reviewers.
        </p>
      </div>
    );
  }

  if (eventIds.length === 0) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-3xl font-bold text-white">Reviewer Portal</h1>
        <p className="mt-4 text-gray-400">
          No event assignments. Organizers score from each event&apos;s CFP
          Review Queue.
        </p>
      </div>
    );
  }

  const eventMeta = new Map(
    assignmentRows.map((r) => [
      r.eventId,
      { name: r.event.name, slug: r.event.slug },
    ])
  );

  const submissions = await prisma.cfpSubmission.findMany({
    where: {
      eventId: { in: eventIds },
      // Reviewers score open pipeline states; organizers still control status.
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
      // Blind review: only this reviewer's scores.
      scores: {
        where: { reviewerClerkId: user.id },
        select: {
          id: true,
          relevance: true,
          clarity: true,
          speakerCred: true,
          overall: true,
          notes: true,
        },
      },
      // COI: only this reviewer's active recusal (clearedAt null).
      recusals: {
        where: {
          reviewerClerkId: user.id,
          clearedAt: null,
        },
        select: {
          id: true,
          reason: true,
          recusedAt: true,
        },
        take: 1,
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const byEvent = new Map<
    string,
    {
      eventId: string;
      eventName: string;
      eventSlug: string;
      submissions: Array<{
        id: string;
        talkTitle: string;
        talkAbstract: string;
        talkFormat: string;
        talkLevel: string;
        trackPreference?: string | null;
        createdAt: string;
        scores: Array<{
          id: string;
          relevance: number;
          clarity: number;
          speakerCred: number;
          overall: number;
          notes?: string;
        }>;
        recused: boolean;
        recusalReason?: string | null;
      }>;
    }
  >();

  for (const eventId of eventIds) {
    const meta = eventMeta.get(eventId);
    if (!meta) continue;
    byEvent.set(eventId, {
      eventId,
      eventName: meta.name,
      eventSlug: meta.slug,
      submissions: [],
    });
  }

  for (const s of submissions) {
    const bucket = byEvent.get(s.eventId);
    if (!bucket) continue;
    const activeRecusal = s.recusals[0];
    bucket.submissions.push({
      id: s.id,
      talkTitle: s.talkTitle,
      talkAbstract: s.talkAbstract,
      talkFormat: s.talkFormat,
      talkLevel: s.talkLevel,
      trackPreference: s.trackPreference,
      createdAt: s.createdAt.toISOString(),
      scores: s.scores.map((sc) => ({
        ...sc,
        notes: sc.notes ?? undefined,
      })),
      recused: Boolean(activeRecusal),
      recusalReason: activeRecusal?.reason ?? null,
    });
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <ReviewerQueueClient queues={[...byEvent.values()]} />
    </div>
  );
}
