/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import ApplicationForm from './application-form';

export const metadata = { title: 'Community partner application' };

export default async function ApplyPage({ params }: { params: Promise<{ eventSlug: string }> }) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true, status: true, visibility: true, demoMode: true },
  });
  if (!event || event.visibility === 'PRIVATE' || event.status !== 'PUBLISHED') notFound();
  return (
    <div className="mx-auto max-w-2xl px-5 py-12">
      <p className="mb-2 text-sm font-medium">{event.name}</p>
      <h1 className="mb-4 text-3xl font-bold">Apply to be a community partner</h1>
      {event.demoMode ? <p>Applications are disabled for demo events.</p> : (
        <ApplicationForm key={eventSlug} eventSlug={eventSlug} />
      )}
    </div>
  );
}
