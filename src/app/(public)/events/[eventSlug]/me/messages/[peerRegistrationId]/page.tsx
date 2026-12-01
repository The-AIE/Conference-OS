/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export const dynamic = 'force-dynamic';

import { ACTIVE_ATTENDEE_STATUSES } from '@/lib/registrations/active-attendee';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { requireAuth } from '@/lib/auth';
import {
  assertNoContactLeak,
  listThreadMessages,
} from '@/lib/attendee-messages';
import { prisma } from '@/lib/db';
import { isBlocked, type MessageSafetyDb } from '@/lib/message-safety';
import { ComposeMessageForm } from '../compose-form';
import { SafetyControls } from '../safety-controls';

interface ThreadPageProps {
  params: Promise<{ eventSlug: string; peerRegistrationId: string }>;
}

export async function generateMetadata({ params }: ThreadPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Conversation · ${event.name}` : 'Conversation',
    robots: { index: false, follow: false },
  };
}

function formatPeerName(peer: {
  firstName: string;
  lastName: string;
}): string {
  return `${peer.firstName} ${peer.lastName}`.trim() || 'Attendee';
}

export default async function MessageThreadPage({ params }: ThreadPageProps) {
  const { eventSlug, peerRegistrationId: rawPeerId } = await params;
  const peerRegistrationId = decodeURIComponent(rawPeerId);
  const userId = await requireAuth(
    `/events/${eventSlug}/me/messages/${encodeURIComponent(peerRegistrationId)}`
  );

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const registration = await prisma.registration.findFirst({
    where: {
      eventId: event.id,
      clerkUserId: userId,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });

  if (!registration) {
    redirect(`/events/${eventSlug}/register`);
  }

  if (peerRegistrationId === registration.id) {
    redirect(`/events/${eventSlug}/me/messages`);
  }

  const peer = await prisma.registration.findFirst({
    where: {
      id: peerRegistrationId,
      eventId: event.id,
      status: { in: ACTIVE_ATTENDEE_STATUSES },
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      organization: true,
      jobTitle: true,
      avatarUrl: true,
      // Never select email/phone for counterparty display.
    },
  });

  if (!peer) {
    notFound();
  }
  assertNoContactLeak(peer);

  const messages = await listThreadMessages(
    prisma as unknown as Parameters<typeof listThreadMessages>[0],
    {
      eventId: event.id,
      myRegistrationId: registration.id,
      peerRegistrationId: peer.id,
    }
  );
  assertNoContactLeak(messages);

  const lastInbound = [...messages]
    .reverse()
    .find((m) => m.direction === 'received');
  const peerName = formatPeerName(peer);

  const peerIsBlocked = await isBlocked(prisma as unknown as MessageSafetyDb, {
    eventId: event.id,
    blockerRegistrationId: registration.id,
    blockedRegistrationId: peer.id,
  });

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto flex w-full max-w-3xl flex-col px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-6">
          <Link
            href={`/events/${eventSlug}/me/messages`}
            className="text-sm font-semibold text-nebula-700 hover:text-nebula-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 rounded"
          >
            ← All messages
          </Link>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
            {peerName}
          </h1>
          {(peer.organization || peer.jobTitle) && (
            <p className="mt-1 text-sm text-gray-600">
              {[peer.organization, peer.jobTitle].filter(Boolean).join(' · ')}
            </p>
          )}
          <p className="mt-2 text-sm text-gray-500">
            Relay conversation — neither party sees the other&apos;s email or
            phone.
          </p>
          {peerIsBlocked ? (
            <p
              role="status"
              className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              You have blocked this attendee. They cannot send you new messages.
            </p>
          ) : null}
        </header>

        <section
          aria-label={`Messages with ${peerName}`}
          className="mb-6 flex-1 space-y-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm"
        >
          {messages.length === 0 ? (
            <p className="py-6 text-center text-sm text-gray-600">
              No messages yet. Say hello below — delivery respects their contact
              policy and community notification preferences.
            </p>
          ) : (
            <ul className="space-y-3">
              {messages.map((msg) => {
                const mine = msg.direction === 'sent';
                return (
                  <li
                    key={msg.id}
                    className={`flex ${mine ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={
                        mine
                          ? 'max-w-[85%] rounded-2xl rounded-br-md bg-nebula-500 px-4 py-2.5 text-sm text-white'
                          : 'max-w-[85%] rounded-2xl rounded-bl-md bg-gray-100 px-4 py-2.5 text-sm text-gray-900'
                      }
                    >
                      <p className="whitespace-pre-wrap break-words">
                        {msg.body}
                      </p>
                      <p
                        className={
                          mine
                            ? 'mt-1 text-[11px] text-nebula-100'
                            : 'mt-1 text-[11px] text-gray-500'
                        }
                      >
                        {mine ? 'You' : peerName}
                        {' · '}
                        {msg.createdAt.toLocaleString(undefined, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                        {mine && msg.status === 'FAILED'
                          ? ' · notify failed'
                          : ''}
                        {mine && msg.status === 'PENDING' ? ' · pending' : ''}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          aria-labelledby="reply-heading"
          className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
        >
          <h2
            id="reply-heading"
            className="text-base font-semibold text-gray-900"
          >
            {messages.length === 0 ? 'Send a message' : 'Reply'}
          </h2>
          <div className="mt-3">
            <ComposeMessageForm
              eventSlug={event.slug}
              toRegistrationId={peer.id}
              peerDisplayName={peerName}
              inReplyToId={lastInbound?.id ?? null}
            />
          </div>
        </section>

        <div className="mt-6">
          <SafetyControls
            eventSlug={event.slug}
            peerRegistrationId={peer.id}
            peerDisplayName={peerName}
            initiallyBlocked={peerIsBlocked}
            lastInboundMessageId={lastInbound?.id ?? null}
          />
        </div>
      </div>
    </main>
  );
}
