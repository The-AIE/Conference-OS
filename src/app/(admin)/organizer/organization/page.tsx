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
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { getOrganization } from '@/lib/organization';
import OrganizationClient, { type EventOption } from './organization-client';

export const metadata: Metadata = {
  title: 'Site settings',
  description: 'Name, logo, featured event and social links for this site.',
};

export default async function OrganizationSettingsPage() {
  await requireAdmin();

  // getOrganization tolerates the table being absent, so this page explains a
  // pending migration instead of throwing a 500 at the organizer.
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
    // Distinguish "no row yet" from "no table yet": the first is normal on a
    // fresh install, the second needs a migration and the organizer should be
    // told rather than left with a form that silently fails on save.
    try {
      await prisma.organization.count();
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2021') tableMissing = true;
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-8">
        <h1 className="text-2xl font-bold text-white">Site settings</h1>
        <p className="mt-2 text-sm text-gray-400">
          Your site&rsquo;s name, logo and links. The public homepage reads these
          values — there is one record for the whole deployment.
        </p>
      </header>

      {tableMissing ? (
        <div role="alert" className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-5">
          <h2 className="font-semibold text-amber-200">A database migration is pending</h2>
          <p className="mt-2 text-sm text-amber-100/80">
            The <code>Organization</code> table does not exist in this database yet, so
            these settings cannot be saved. Apply the pending migration, then reload
            this page. Until then the public site falls back to its default name.
          </p>
        </div>
      ) : (
        <OrganizationClient organization={organization} events={events} />
      )}
    </div>
  );
}
