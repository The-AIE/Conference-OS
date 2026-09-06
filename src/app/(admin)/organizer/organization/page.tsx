/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Site settings — the Organization singleton.
 *
 * Site-wide, not event-scoped, so it lives at /organizer/organization rather
 * than under an event workspace, and it uses requireAdmin() rather than the
 * event-scoped guard.
 */
export const dynamic = 'force-dynamic';

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { classifyMissingOrganization, getOrganization } from '@/lib/organization';
import OrganizationClient, { type EventOption } from './organization-client';

export const metadata: Metadata = {
  title: 'Site settings',
  description: 'Name, logo, featured event and social links for this site.',
};

export default async function OrganizationSettingsPage() {
  await requireAdmin();

  // getOrganization degrades to null when the table is absent (P2021) or a
  // column is missing (P2022), so this page classifies the absence and
  // explains a pending migration instead of throwing a 500 — or showing an
  // empty writable form over a live row (#1820).
  const organization = await getOrganization();

  let events: EventOption[] = [];
  let tableMissing = false;
  try {
    events = await prisma.event.findMany({
      where: { status: { in: ['PUBLISHED', 'COMPLETED'] } },
      select: { id: true, name: true, status: true },
      orderBy: { startDate: 'desc' },
      take: 50,
    });
  } catch {
    events = [];
  }

  if (!organization) {
    const reason = await classifyMissingOrganization();
    tableMissing = reason === 'schema-mismatch';
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-8">
        <h1 className="text-2xl font-bold text-white">Site settings</h1>
        <p className="mt-2 text-sm text-gray-400">
          Your site&rsquo;s name, logo and links. The public homepage reads these
          values — there is one record for the whole deployment.
        </p>
        <Link
          href="/organizer/organization/homepage"
          className="mt-4 inline-flex min-h-11 items-center rounded-md border border-gray-600 px-4 py-2 text-sm font-semibold text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
        >
          Manage homepage order and visibility
        </Link>
      </header>

      {tableMissing ? (
        <div role="alert" className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-5">
          <h2 className="font-semibold text-amber-200">A database migration is pending</h2>
          <p className="mt-2 text-sm text-amber-100/80">
            This deployment&rsquo;s Organization data doesn&rsquo;t match the current
            schema yet, so these settings can&rsquo;t be safely edited. Apply the
            pending migration, then reload this page. Until then the public site
            falls back to its defaults.
          </p>
        </div>
      ) : (
        <OrganizationClient organization={organization} events={events} />
      )}
    </div>
  );
}
