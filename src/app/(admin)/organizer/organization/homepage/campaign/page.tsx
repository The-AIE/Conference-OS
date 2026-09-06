/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const dynamic = 'force-dynamic';

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAuthorized } from '@/lib/authz';
import { prisma } from '@/lib/db';
import CampaignPhaseClient from './campaign-phase-client';
import {
  CAMPAIGN_PHASE_ADMIN_MAX_ROWS,
  type CampaignPhaseAdminRow,
} from './campaign-phase-core';

const ROUTE = '/organizer/organization/homepage/campaign';

export const metadata: Metadata = {
  title: 'Campaign phases',
  description: 'Manage dated homepage campaign phases for the featured event.',
};

function SetupAlert({ title, message }: { title: string; message: string }) {
  return (
    <div role="alert" className="rounded-lg border border-amber-700/60 bg-amber-950/40 p-5">
      <h2 className="font-semibold text-amber-200">{title}</h2>
      <p className="mt-2 text-sm text-amber-100/80">{message}</p>
    </div>
  );
}

export default async function CampaignPhasePage() {
  await requireAuthorized('organizer:admin', ROUTE);

  let organization:
    | {
        id: string;
        name: string;
        homepageSections: Array<{ key: string }>;
        featuredEvent: {
          id: string;
          name: string;
          slug: string;
          campaignPhases: Array<{
            id: string;
            key: string;
            label: string;
            startsAt: Date;
            ctaText: string | null;
            ctaHref: string | null;
            altText: string | null;
            altHref: string | null;
            showKeys: string[];
            hideKeys: string[];
            updatedAt: Date;
          }>;
        } | null;
      }
    | null = null;
  let loadFailed = false;

  try {
    organization = await prisma.organization.findFirst({
      select: {
        id: true,
        name: true,
        homepageSections: {
          select: { key: true },
          orderBy: { key: 'asc' },
          take: CAMPAIGN_PHASE_ADMIN_MAX_ROWS + 1,
        },
        featuredEvent: {
          select: {
            id: true,
            name: true,
            slug: true,
            campaignPhases: {
              select: {
                id: true,
                key: true,
                label: true,
                startsAt: true,
                ctaText: true,
                ctaHref: true,
                altText: true,
                altHref: true,
                showKeys: true,
                hideKeys: true,
                updatedAt: true,
              },
              orderBy: [{ startsAt: 'asc' }, { key: 'asc' }],
              take: CAMPAIGN_PHASE_ADMIN_MAX_ROWS + 1,
            },
          },
        },
      },
    });
  } catch {
    loadFailed = true;
  }

  const tooManyRows =
    (organization?.homepageSections.length ?? 0) > CAMPAIGN_PHASE_ADMIN_MAX_ROWS ||
    (organization?.featuredEvent?.campaignPhases.length ?? 0) > CAMPAIGN_PHASE_ADMIN_MAX_ROWS;
  const rows: CampaignPhaseAdminRow[] =
    organization?.featuredEvent?.campaignPhases.map((row) => ({
      ...row,
      startsAt: row.startsAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })) ?? [];

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-8">
        <Link href="/organizer/organization/homepage" className="text-sm font-medium text-blue-400 hover:text-blue-300">
          ← Homepage order and visibility
        </Link>
        <h1 className="mt-3 text-2xl font-bold text-white">Campaign phases</h1>
        <p className="mt-2 text-sm text-gray-400">
          Create dated, whole-phase homepage campaign decisions for the Organization&apos;s featured event.
        </p>
      </header>

      {loadFailed ? (
        <SetupAlert title="Campaign phases are unavailable" message="Campaign phase data could not be loaded. Reload after the deployment database is available." />
      ) : !organization ? (
        <SetupAlert title="Organization setup required" message="Create the Organization in Site settings before managing campaign phases." />
      ) : !organization.featuredEvent ? (
        <SetupAlert title="Featured event required" message="Choose a featured event in Site settings before managing campaign phases." />
      ) : tooManyRows ? (
        <SetupAlert title="Campaign phases are unavailable" message={`This editor found more than ${CAMPAIGN_PHASE_ADMIN_MAX_ROWS} homepage sections or campaign phases and will not save a partial set.`} />
      ) : (
        <CampaignPhaseClient
          organizationId={organization.id}
          organizationName={organization.name}
          eventId={organization.featuredEvent.id}
          eventName={organization.featuredEvent.name}
          eventSlug={organization.featuredEvent.slug}
          homepageKeys={organization.homepageSections.map((row) => row.key)}
          initialRows={rows}
        />
      )}
    </main>
  );
}
