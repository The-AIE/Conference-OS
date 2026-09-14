/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { toSlackSettingsDto } from '@/lib/integrations/slack';
import { toEmbedConfigDto } from '@/lib/embed-config';
import { toDiscordSettingsDto } from '@/lib/integrations/discord';
import { listLegalDocumentsForAdmin } from '@/lib/legal-documents-db';
import {
  evaluateRequiredLegalDocumentsReadiness,
  toLegalDocumentStateInputs,
} from '@/lib/legal-documents';
import SettingsPageClient from './settings-client';
import { getCachedOrgRootBranding } from '@/lib/organization-root-branding';
import { resolveOrganizationIcons } from '@/lib/site-favicon';
import {
  findSeededRowsForEvent,
  type SeedProvenanceDb,
} from '@/lib/seed-provenance';

interface SettingsPageProps {
  params: Promise<{
    slug: string;
  }>;
  searchParams?: Promise<{
    tab?: string | string[];
  }>;
}

export default async function SettingsPage({ params, searchParams }: SettingsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  const requestedTab = (await searchParams)?.tab;
  const initialTab = Array.isArray(requestedTab) ? requestedTab[0] : requestedTab;
  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      venue: {
        include: {
          rooms: {
            where: { isActive: true },
            orderBy: { name: 'asc' },
          },
        },
      },
      ticketTypes: {
        orderBy: { createdAt: 'asc' },
      },
      tracks: {
        include: {
          room: true,
        },
        orderBy: { name: 'asc' },
      },
      customPolicies: {
        orderBy: { displayOrder: 'asc' },
      },
      faqItems: {
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
      },
      pageConfig: true,
      justificationConfig: true,
      // #1213: public landing section order + visibility for the Public page tab.
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: {
          sectionKey: true,
          position: true,
          isVisible: true,
        },
      },
      // #322: hero marquee orgs for the Public page settings tab.
      attendeeOrganizations: {
        orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          name: true,
          logoUrl: true,
          displayOrder: true,
        },
      },
    },
  });

  if (!event) {
    notFound();
  }

  // #116: never send the password hash to the client — only a boolean flag.
  // Keep accessPasswordHash: null so Event-typed child sections still typecheck.
  const hasAccessPassword = Boolean(event.accessPasswordHash);
  const { attendeeOrganizations, pageSections, ...eventWithoutOrgs } = event;
  const clientEvent = {
    ...eventWithoutOrgs,
    accessPasswordHash: null as string | null,
    hasAccessPassword,
  };

  const [
    venues,
    slackIntegration,
    discordIntegration,
    testimonials,
    embedConfigs,
    legalDocumentRows,
    seededRows,
  ] = await Promise.all([
      prisma.venue.findMany({
        include: {
          rooms: {
            where: { isActive: true },
            orderBy: { name: 'asc' },
          },
        },
        orderBy: { name: 'asc' },
      }),
      // Never select webhookUrl in the render path. React receives only the
      // redacted status DTO produced below.
      prisma.slackIntegration.findUnique({
        where: { eventId: event.id },
        select: { enabled: true, triggers: true },
      }),
      prisma.discordIntegration.findUnique({
        where: { eventId: event.id },
        select: { enabled: true, triggers: true },
      }),
      prisma.eventTestimonial.findMany({
        where: { eventId: event.id },
        orderBy: [{ isHighlighted: 'desc' }, { createdAt: 'desc' }],
      }),
      prisma.embedConfig.findMany({
        where: { eventId: event.id },
        orderBy: { createdAt: 'desc' },
      }),
      listLegalDocumentsForAdmin(),
      findSeededRowsForEvent(prisma as unknown as SeedProvenanceDb, event.id),
    ]);

  const legalGoLive = evaluateRequiredLegalDocumentsReadiness(
    toLegalDocumentStateInputs(legalDocumentRows)
  );

  const iconSelection = resolveOrganizationIcons(await getCachedOrgRootBranding());

  return (
    <SettingsPageClient
      siteIcons={iconSelection.kind === 'atai-bundle' ? iconSelection.icons : null}
      event={clientEvent}
      venues={venues}
      slackSettings={toSlackSettingsDto(slackIntegration)}
      discordSettings={toDiscordSettingsDto(discordIntegration)}
      testimonials={testimonials}
      embedConfigs={embedConfigs.map((c) => toEmbedConfigDto(c))}
      attendeeOrganizations={attendeeOrganizations}
      pageSections={pageSections}
      initialTab={initialTab}
      legalGoLive={{
        ready: legalGoLive.done,
        summary: legalGoLive.description,
      }}
      seededRows={seededRows}
    />
  );
}
