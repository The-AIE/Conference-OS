/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
import { isResendConfigured } from '@/lib/resend';
import {
  ORGANIZER_EMAIL_INTEGRATION_ID,
  parseOrganizerEmailSettings,
} from '@/lib/organizer-notifications/settings';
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
  const access = await requireAdminOrDemoEvent(slug);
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
      // Load public landing sections in canonical order with their visibility for the Public page editor.
      pageSections: {
        orderBy: [{ position: 'asc' }, { sectionKey: 'asc' }],
        select: {
          sectionKey: true,
          position: true,
          isVisible: true,
        },
      },
      // Load curated hero-marquee organizations for the Public page settings.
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

  // Send only the presence of a shared password, never its hash. Set accessPasswordHash to null to
  // preserve the Event-shaped client props.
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
    emailIntegration,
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
      // Recipient addresses are private even when this event allows demo previews.
      access.mode === 'admin'
        ? prisma.eventIntegration.findUnique({
            where: {
              eventId_integrationId: {
                eventId: event.id,
                integrationId: ORGANIZER_EMAIL_INTEGRATION_ID,
              },
            },
            select: { config: true, enabled: true },
          })
        : Promise.resolve(null),
    ]);

  const legalGoLive = evaluateRequiredLegalDocumentsReadiness(
    toLegalDocumentStateInputs(legalDocumentRows)
  );
  const emailNotificationSettings = parseOrganizerEmailSettings(emailIntegration?.config);
  if (!emailIntegration?.enabled) {
    emailNotificationSettings.registrations = false;
    emailNotificationSettings.cfp = false;
    emailNotificationSettings.registrationsSince = null;
    emailNotificationSettings.cfpSince = null;
  }

  return (
    <SettingsPageClient
      event={clientEvent}
      venues={venues}
      slackSettings={toSlackSettingsDto(slackIntegration)}
      discordSettings={toDiscordSettingsDto(discordIntegration)}
      emailNotificationSettings={emailNotificationSettings}
      emailNotificationsConfigured={access.mode === 'admin' && isResendConfigured()}
      emailNotificationsReadOnly={access.readOnly}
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
