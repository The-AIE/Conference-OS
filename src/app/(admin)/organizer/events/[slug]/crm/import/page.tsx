/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import CrmNav from '../crm-nav';
import ProspectImportForm from './import-form';

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function CrmProspectImportPage({ params }: Props) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-3xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">
            Import outreach prospects (CSV). Dry-run first; collisions are never
            auto-merged. Prospects are not attendees and stay out of
            AttendeeConsent-gated flows until they register.
          </p>
        </header>
        <CrmNav slug={event.slug} active="people" />
        <p className="mb-4 text-sm">
          <Link
            href={`/organizer/events/${event.slug}/crm`}
            className="text-blue-400 hover:text-blue-300"
          >
            ← Back to people
          </Link>
        </p>
        <ProspectImportForm slug={event.slug} />
      </div>
    </div>
  );
}
