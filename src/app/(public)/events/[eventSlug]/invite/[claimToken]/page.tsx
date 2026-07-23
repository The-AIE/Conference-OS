/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { TokenFlowState } from '@/components/token-flow-state';
import { buildSignInUrl } from '@/lib/auth-redirect';
import {
  hashInviteClaimToken,
  inviteClaimUnavailableReason,
  isInviteClaimTokenShape,
} from '@/lib/invite-lists';
import { publiclyPurchasableTicketTypeWhere } from '@/lib/public-tickets';
import { markInviteOpenedByToken } from '../actions';
import InviteClaimClient from './claim-client';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Event invitation',
  robots: { index: false, follow: false },
};

/** Compare claim expiry outside the component body (react-hooks/purity). */
function isClaimTokenExpired(expiresAt: Date | string): boolean {
  return new Date(expiresAt).getTime() <= Date.now();
}

export default async function InviteClaimPage({
  params,
}: {
  params: Promise<{ eventSlug: string; claimToken: string }>;
}) {
  const { eventSlug, claimToken } = await params;
  const returnPath = `/events/${eventSlug}/invite/${claimToken}`;
  const signInHref = buildSignInUrl(returnPath);

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      registrationQuestions: {
        where: { active: true },
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      },
    },
  });

  if (!claimToken?.trim() || !isInviteClaimTokenShape(claimToken)) {
    return (
      <TokenFlowState
        tone="missing"
        title="Open the full link from your email"
        message="This invitation page needs the secure token from your invite email."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
        signInHref={signInHref}
      />
    );
  }

  const tokenHash = hashInviteClaimToken(claimToken);
  const invitee = await prisma.invitee.findUnique({
    where: { claimTokenHash: tokenHash },
    select: {
      id: true,
      email: true,
      name: true,
      status: true,
      suppressed: true,
      registrationId: true,
      claimTokenHash: true,
      claimTokenExpiresAt: true,
      inviteList: {
        select: {
          name: true,
          event: { select: { id: true, slug: true, name: true } },
        },
      },
    },
  });

  if (!invitee || invitee.inviteList.event.slug !== eventSlug) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This claim link is invalid or expired"
        message="Invitation links are single-use and time-limited. Ask the event organizer for a new invitation if you still need to register."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
        signInHref={signInHref}
      />
    );
  }

  const unavailable = inviteClaimUnavailableReason({
    status: invitee.status,
    suppressed: invitee.suppressed,
    claimTokenHash: invitee.claimTokenHash,
    claimTokenExpiresAt: invitee.claimTokenExpiresAt,
    eventSlug: invitee.inviteList.event.slug,
    expectedEventSlug: eventSlug,
    registrationId: invitee.registrationId,
  });

  if (unavailable) {
    const tone =
      invitee.status === 'REGISTERED' || invitee.registrationId
        ? 'used'
        : invitee.claimTokenExpiresAt && isClaimTokenExpired(invitee.claimTokenExpiresAt)
          ? 'expired'
          : 'invalid';
    return (
      <TokenFlowState
        tone={tone}
        title={
          tone === 'used'
            ? 'This invitation was already used'
            : tone === 'expired'
              ? 'This claim link has expired'
              : 'This invitation is unavailable'
        }
        message={unavailable}
        eventSlug={invitee.inviteList.event.slug}
        eventName={invitee.inviteList.event.name}
        signInHref={
          tone === 'used'
            ? buildSignInUrl(`/events/${eventSlug}/me`)
            : signInHref
        }
      />
    );
  }

  // Mark opened on successful view (status INVITED → OPENED)
  await markInviteOpenedByToken(claimToken, eventSlug);

  const tickets = event
    ? await prisma.ticketType.findMany({
        where: {
          eventId: event.id,
          ...publiclyPurchasableTicketTypeWhere(),
        },
        orderBy: [{ price: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          price: true,
          description: true,
        },
      })
    : [];

  // Invite redemption is complimentary (paidAmountCents 0) — show catalog
  // for choice of pass type only.
  const payload = {
    claimToken,
    email: invitee.email,
    name: invitee.name,
    listName: invitee.inviteList.name,
    claimTokenExpiresAt: invitee.claimTokenExpiresAt
      ? invitee.claimTokenExpiresAt.toISOString()
      : null,
    event: {
      slug: invitee.inviteList.event.slug,
      name: invitee.inviteList.event.name,
      registrationQuestions: event?.registrationQuestions ?? [],
    },
    tickets: tickets.map((t) => ({
      id: t.id,
      name: t.name,
      priceCents: t.price,
      description: t.description,
    })),
  };

  return <InviteClaimClient invite={JSON.parse(JSON.stringify(payload))} />;
}
