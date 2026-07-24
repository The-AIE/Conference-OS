/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { eventNeedsPasswordGate } from '@/lib/event-access';
import { resolveEventAccessGate } from '@/lib/event-access-server';
import { EventAccessForm } from './access-form';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Event access',
  robots: { index: false, follow: false },
};

interface AccessPageProps {
  params: Promise<{ eventSlug: string }>;
  searchParams?: Promise<{ next?: string | string[] }>;
}

/** Only allow same-event relative next paths (open-redirect safe). */
function safeNextPath(eventSlug: string, raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const fallback = `/events/${eventSlug}`;
  if (!value || typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed.startsWith(`/events/${eventSlug}`)) return fallback;
  if (trimmed.includes('://') || trimmed.includes('//')) return fallback;
  if (trimmed.includes('\\')) return fallback;
  return trimmed;
}

export default async function EventAccessPage({
  params,
  searchParams,
}: AccessPageProps) {
  const { eventSlug } = await params;
  const sp = (await searchParams) ?? {};
  const nextPath = safeNextPath(eventSlug, sp.next);

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      name: true,
      slug: true,
      visibility: true,
      accessPasswordHash: true,
    },
  });

  if (!event) {
    notFound();
  }

  // Not private or no password — nothing to unlock.
  if (!eventNeedsPasswordGate(event.visibility, event.accessPasswordHash)) {
    redirect(nextPath);
  }

  // Already unlocked — skip the form (evaluate without access-path bypass).
  const unlocked = await resolveEventAccessGate({
    visibility: event.visibility,
    accessPasswordHash: event.accessPasswordHash,
    eventSlug,
    isAccessPath: false,
  });
  if (unlocked.allowed) {
    redirect(nextPath);
  }

  return (
    <div className="ata-theme flex min-h-[70vh] items-center justify-center bg-space-900 px-4 py-16">
      <div className="w-full max-w-md rounded-xl border border-white/10 bg-space-800 p-8 shadow-lg">
        <h1 className="text-2xl font-bold text-white">Private event</h1>
        <p className="mt-2 text-sm text-gray-400">
          <span className="font-medium text-gray-200">{event.name}</span> is
          invite-only. Enter the access password shared with you to continue.
        </p>
        <div className="mt-6">
          <EventAccessForm eventSlug={event.slug} nextPath={nextPath} />
        </div>
      </div>
    </div>
  );
}
