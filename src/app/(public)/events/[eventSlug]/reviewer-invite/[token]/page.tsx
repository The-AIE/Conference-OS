/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { TokenFlowState } from '@/components/token-flow-state';
import {
  cfpReviewerInviteUnavailableReason,
  verifyCfpReviewerInviteToken,
} from '@/lib/cfp-reviewer-invite';
import { claimCfpReviewerInviteAction } from '../actions';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'CFP reviewer invitation',
  robots: { index: false, follow: false },
};

/** Compare invite expiry outside the component body (react-hooks/purity). */
function isInviteTokenExpired(expiresAt: Date | string): boolean {
  return new Date(expiresAt).getTime() <= Date.now();
}

/**
 * Magic-link claim landing for external CFP reviewers (#448).
 *
 * Verifies HMAC-signed, expiring, single-use token. On success, grants a
 * scoped session cookie (no full account required) and redirects to the
 * event review queue. Optional Clerk sign-in is offered after claim for
 * accountability, but is not required to start scoring.
 */
export default async function CfpReviewerInviteClaimPage({
  params,
}: {
  params: Promise<{ eventSlug: string; token: string }>;
}) {
  const { eventSlug, token: rawParam } = await params;
  const token = decodeURIComponent(rawParam || '');

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });

  const payload = verifyCfpReviewerInviteToken(token);
  if (!payload) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This invitation link is invalid or expired"
        message="Reviewer invitation links are signed, single-use, and time-limited. Ask the event organizer to re-invite you if you still need access."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
      />
    );
  }

  if (!event || event.id !== payload.eid) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This invitation link is invalid"
        message="This link does not match the event. Use the full URL from your invitation email."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
      />
    );
  }

  const reviewer = await prisma.cfpReviewer.findUnique({
    where: { id: payload.rid },
    select: {
      id: true,
      email: true,
      name: true,
      status: true,
      inviteTokenJti: true,
      inviteTokenExpiresAt: true,
      inviteTokenUsedAt: true,
      eventId: true,
    },
  });

  if (!reviewer || reviewer.eventId !== event.id) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This invitation link is invalid or expired"
        message="Ask the event organizer to re-invite you if you still need access."
        eventSlug={event.slug}
        eventName={event.name}
      />
    );
  }

  // Already used but visitor may still have session / re-open link after claim.
  if (reviewer.inviteTokenUsedAt && reviewer.status === 'ACTIVE') {
    return (
      <main className="mx-auto min-h-screen max-w-2xl px-4 py-16">
        <div className="rounded-2xl border border-green-200 bg-white p-8 text-center shadow-sm">
          <h1 className="text-3xl font-bold text-gray-950">
            Invitation already accepted
          </h1>
          <p className="mt-3 text-gray-600">
            Your reviewer access for <strong>{event.name}</strong> is active.
            Open the review queue to score submissions.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href={`/events/${event.slug}/reviewer`}
              className="inline-flex rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white hover:bg-nebula-700"
              data-testid="cfp-reviewer-open-queue"
            >
              Open review queue
            </Link>
            <Link
              href="/reviewer"
              className="inline-flex rounded-lg border border-gray-300 px-5 py-3 font-semibold text-gray-800 hover:bg-gray-50"
            >
              Reviewer portal (sign-in)
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const unavailable = cfpReviewerInviteUnavailableReason({
    status: reviewer.status,
    inviteTokenJti: reviewer.inviteTokenJti,
    inviteTokenExpiresAt: reviewer.inviteTokenExpiresAt,
    inviteTokenUsedAt: reviewer.inviteTokenUsedAt,
    eventId: reviewer.eventId,
    expectedEventId: event.id,
    payloadJti: payload.jti,
  });

  if (unavailable) {
    const expired =
      reviewer.inviteTokenExpiresAt &&
      isInviteTokenExpired(reviewer.inviteTokenExpiresAt);
    const tone =
      reviewer.status === 'REMOVED'
        ? 'invalid'
        : reviewer.inviteTokenUsedAt
          ? 'used'
          : expired
            ? 'expired'
            : 'invalid';
    return (
      <TokenFlowState
        tone={tone}
        title={
          reviewer.status === 'REMOVED'
            ? 'This invitation was revoked'
            : reviewer.inviteTokenUsedAt
              ? 'This invitation was already used'
              : expired
                ? 'This invitation has expired'
                : 'This invitation is unavailable'
        }
        message={unavailable}
        eventSlug={event.slug}
        eventName={event.name}
      />
    );
  }

  // Claim: consume token, set scoped session cookie, promote ACTIVE.
  const result = await claimCfpReviewerInviteAction({
    eventSlug: event.slug,
    token,
  });

  if (result.success) {
    redirect(`/events/${event.slug}/reviewer`);
  }

  return (
    <TokenFlowState
      tone="invalid"
      title="Could not accept invitation"
      message={result.error}
      eventSlug={event.slug}
      eventName={event.name}
    />
  );
}
