/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import type { Metadata } from 'next';
import Link from 'next/link';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import { prisma } from '@/lib/db';
import {
  hashTransferToken,
  isTransferTokenShape,
  transferUnavailableReason,
} from '@/lib/ticket-transfer';
import { refundTransferDeadlineInstant } from '@/lib/ticket-refund-deadline';
import { TokenFlowState } from '@/components/token-flow-state';
import { buildSignInUrl } from '@/lib/auth-redirect';
import TransferClient from './transfer-client';

export const metadata: Metadata = {
  title: 'Transfer ticket',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

interface TransferPageProps {
  params: Promise<{ eventSlug: string; token: string }>;
}

export default async function TransferPage({ params }: TransferPageProps) {
  const { eventSlug, token } = await params;
  const returnPath = `/events/${eventSlug}/register/transfer/${token}`;
  const signInHref = buildSignInUrl(returnPath);

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, slug: true },
  });

  if (!isTransferTokenShape(token)) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This transfer link is invalid"
        message="The link may be incomplete or mistyped. Open the full transfer link from your email to continue."
        eventSlug={event?.slug ?? eventSlug}
        eventName={event?.name}
        signInHref={signInHref}
      />
    );
  }

  const tokenHash = hashTransferToken(token);

  const registration = await prisma.registration.findFirst({
    where: { transferTokenHash: tokenHash },
    include: {
      event: {
        select: {
          name: true,
          slug: true,
          timezone: true,
          ticketTransfersEnabled: true,
          startDate: true,
        },
      },
      ticketType: { select: { name: true } },
    },
  });

  if (!registration) {
    const completed = await prisma.auditLog.findFirst({
      where: {
        actorId: `transfer:${tokenHash}`,
        action: 'REGISTRATION_TRANSFERRED',
      },
      select: { entityId: true },
    });
    if (!completed) {
      return (
        <TokenFlowState
          tone="invalid"
          title="This transfer link is invalid or expired"
          message="We could not find an open transfer for this link. Request a new transfer from your confirmation email if you still need one."
          eventSlug={event?.slug ?? eventSlug}
          eventName={event?.name}
          signInHref={signInHref}
        />
      );
    }
    const completedRegistration = await prisma.registration.findFirst({
      where: { id: completed.entityId, event: { slug: eventSlug } },
      select: { id: true },
    });
    if (!completedRegistration) {
      return (
        <TokenFlowState
          tone="invalid"
          title="This transfer link is invalid or expired"
          message="We could not find an open transfer for this link."
          eventSlug={event?.slug ?? eventSlug}
          eventName={event?.name}
          signInHref={signInHref}
        />
      );
    }
    return (
      <main className="mx-auto min-h-screen max-w-2xl px-4 py-16">
        <div className="rounded-2xl border border-green-200 bg-white p-8 text-center shadow-sm">
          <CheckCircle2 className="mx-auto h-14 w-14 text-green-600" />
          <h1 className="mt-4 text-3xl font-bold text-gray-950">Ticket transferred</h1>
          <p className="mt-3 text-gray-600">
            This single-use link has already completed its transfer.
          </p>
          <Link
            href={`/events/${eventSlug}`}
            className="mt-6 inline-flex rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white"
          >
            Back to event
          </Link>
        </div>
      </main>
    );
  }

  if (registration.event.slug !== eventSlug) {
    return (
      <TokenFlowState
        tone="invalid"
        title="This transfer link is for a different event"
        message="Open the transfer link from the email for the correct event."
        eventSlug={eventSlug}
        eventName={event?.name}
      />
    );
  }

  const now = new Date();
  const transferDeadline = refundTransferDeadlineInstant(
    registration.event.startDate,
    registration.event.timezone
  );
  const unavailable =
    !registration.transferTokenExpiresAt ||
    registration.transferTokenExpiresAt.getTime() <= now.getTime()
      ? 'This transfer link has expired'
      : transferUnavailableReason({
          transfersEnabled: registration.event.ticketTransfersEnabled ?? false,
          cutoffAt: transferDeadline,
          status: registration.status,
          checkInAt: registration.checkInAt,
          now,
        });

  if (unavailable || !transferDeadline) {
    return (
      <main className="mx-auto min-h-screen max-w-2xl px-4 py-16">
        <div className="rounded-2xl border border-amber-200 bg-white p-8 text-center shadow-sm">
          <ShieldAlert className="mx-auto h-14 w-14 text-amber-600" />
          <h1 className="mt-4 text-3xl font-bold text-gray-950">Transfer unavailable</h1>
          <p className="mt-3 text-gray-600">{unavailable}</p>
          <Link
            href={`/events/${eventSlug}`}
            className="mt-6 inline-flex rounded-lg bg-nebula-600 px-5 py-3 font-semibold text-white"
          >
            Back to event
          </Link>
        </div>
      </main>
    );
  }

  const cutoffLabel = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: registration.event.timezone,
  }).format(transferDeadline);

  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-12 sm:py-16">
      <TransferClient
        eventSlug={eventSlug}
        eventName={registration.event.name}
        ticketTypeName={registration.ticketType.name}
        token={token}
        cutoffLabel={cutoffLabel}
        currentAttendee={{
          firstName: registration.firstName,
          lastName: registration.lastName,
        }}
      />
    </main>
  );
}
