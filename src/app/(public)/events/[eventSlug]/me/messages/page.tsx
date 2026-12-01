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
  listThreadSummaries,
} from '@/lib/attendee-messages';
import { prisma } from '@/lib/db';
import { ComposeMessageForm } from './compose-form';

interface MessagesInboxPageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ to?: string }>;
}

export async function generateMetadata({ params }: MessagesInboxPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Messages · ${event.name}` : 'Messages',
    robots: { index: false, follow: false },
  };
}

function formatPeerName(peer: {
  firstName: string;
  lastName: string;
}): string {
  return `${peer.firstName} ${peer.lastName}`.trim() || 'Attendee';
}

export default async function MessagesInboxPage({
  params,
  searchParams,
}: MessagesInboxPageProps) {
  const { eventSlug } = await params;
  const { to: toParam } = await searchParams;
  const userId = await requireAuth(`/events/${eventSlug}/me/messages`);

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

  const threads = await listThreadSummaries(
    prisma as unknown as Parameters<typeof listThreadSummaries>[0],
    {
      eventId: event.id,
      registrationId: registration.id,
    }
  );
  assertNoContactLeak(threads);

  const composeTo = typeof toParam === 'string' ? toParam.trim() : '';
  let composePeer: {
    id: string;
    firstName: string;
    lastName: string;
    organization: string | null;
    jobTitle: string | null;
  } | null = null;

  if (composeTo && composeTo !== registration.id) {
    const peer = await prisma.registration.findFirst({
      where: {
        id: composeTo,
        eventId: event.id,
        status: { in: ACTIVE_ATTENDEE_STATUSES },
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        organization: true,
        jobTitle: true,
        // Intentionally omit email/phone from select + response.
      },
    });
    if (peer) {
      composePeer = peer;
      assertNoContactLeak(peer);
    }
  }

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Peer messages
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900">
            Inbox
          </h1>
          <p className="mt-2 max-w-2xl text-base text-gray-600">
            Platform-relayed messages for{' '}
            <span className="font-semibold text-gray-900">{event.name}</span>.
            Contact details stay private on both sides.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href={`/events/${eventSlug}/me`}
              className="text-sm font-semibold text-nebula-700 hover:text-nebula-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 rounded"
            >
              ← Attendee home
            </Link>
            <Link
              href={`/preferences`}
              className="text-sm font-semibold text-gray-600 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 rounded"
            >
              Communication preferences
            </Link>
          </div>
        </header>

        {composePeer ? (
          <section
            aria-labelledby="compose-heading"
            className="mb-8 rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
          >
            <h2
              id="compose-heading"
              className="text-lg font-semibold text-gray-900"
            >
              New message
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              To {formatPeerName(composePeer)}
              {composePeer.organization
                ? ` · ${composePeer.organization}`
                : ''}
              {composePeer.jobTitle ? ` · ${composePeer.jobTitle}` : ''}
            </p>
            <div className="mt-4">
              <ComposeMessageForm
                eventSlug={event.slug}
                toRegistrationId={composePeer.id}
                peerDisplayName={formatPeerName(composePeer)}
              />
            </div>
          </section>
        ) : null}

        <section aria-labelledby="threads-heading">
          <h2
            id="threads-heading"
            className="text-lg font-semibold text-gray-900"
          >
            Conversations
          </h2>
          {threads.length === 0 ? (
            <div className="mt-4 rounded-xl border border-dashed border-gray-300 bg-white/70 px-5 py-8 text-center">
              <p className="text-sm font-medium text-gray-900">
                No messages yet
              </p>
              <p className="mt-2 text-sm text-gray-600">
                When directory browse ships, you can start a conversation from
                an attendee profile. You can also open a compose link with{' '}
                <code className="rounded bg-gray-100 px-1 text-xs">
                  ?to=&lt;registrationId&gt;
                </code>
                .
              </p>
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
              {threads.map((thread) => {
                const name = formatPeerName(thread.peer);
                const href = `/events/${eventSlug}/me/messages/${encodeURIComponent(thread.peer.registrationId)}`;
                return (
                  <li key={thread.peer.registrationId}>
                    <Link
                      href={href}
                      className="flex flex-col gap-1 px-4 py-4 transition-colors hover:bg-nebula-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-nebula-500 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <span className="min-w-0">
                        <span className="block font-semibold text-gray-900">
                          {name}
                        </span>
                        {thread.peer.organization ? (
                          <span className="block text-xs text-gray-500">
                            {thread.peer.organization}
                            {thread.peer.jobTitle
                              ? ` · ${thread.peer.jobTitle}`
                              : ''}
                          </span>
                        ) : null}
                        <span className="mt-1 block truncate text-sm text-gray-600">
                          {thread.lastMessage.direction === 'sent'
                            ? 'You: '
                            : ''}
                          {thread.lastMessage.bodyPreview}
                        </span>
                      </span>
                      <span className="shrink-0 text-xs text-gray-500">
                        {thread.messageCount}{' '}
                        {thread.messageCount === 1 ? 'message' : 'messages'}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
