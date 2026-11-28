/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

/**
 * For new sponsor mail, let existing thread evidence win first, then route in order by sponsors
 * plus-address, exactly one open sponsorship deal for the sender, exact queue inbound address,
 * cross-event TO_ADDRESS rule, organization sponsorship event, or exactly one eligible current or
 * upcoming event. Generic aliases and rules must never outrank plus-address or unique-deal
 * evidence, the former sole-default shortcut is not a catch-all, and unresolved mail is held
 * fail-closed as UnroutedInboundEmail.
 */

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getSiteOrganizationId } from '@/lib/crm/contact-spine';
import {
  isOpenSponsorshipDeal,
  normalizeCrmEmail,
} from '@/lib/crm/local-core';
import { SPONSORS_QUEUE_SLUG } from '@/lib/support/defaults';
import {
  firstSponsorsPlusEventSlug,
  receivingDomainsFromInboundAddresses,
} from '@/lib/support/plus-tag';
import {
  matchQueueByInboundAddress,
  selectRoutingQueue,
  type RoutingRuleInput,
} from '@/lib/support/routing';
import { ensureDefaultSupportQueues } from '@/lib/support/queues';

export type NewMailRouteVia =
  | 'inbound_address'
  | 'sponsors_plus_slug'
  | 'to_address_rule'
  | 'unique_open_deal'
  | 'sponsorship_inbox_event'
  | 'single_current_upcoming';

export type NewMailRoute =
  | { eventId: string; queueId: string; via: NewMailRouteVia }
  | null;

/**
 * Current/upcoming predicate reused from the public events directory
 * (`src/components/events-directory.tsx`): PUBLISHED and endDate >= now.
 * An in-progress multi-day conference stays current until it actually ends.
 *
 * Visibility is NOT applied here — inbound routing is not a public listing,
 * so a PRIVATE upcoming event remains eligible.
 */
export function eligibleCurrentUpcomingWhere(
  now: Date,
): Prisma.EventWhereInput {
  return {
    status: 'PUBLISHED',
    endDate: { gte: now },
  };
}

export async function getSponsorsQueueId(
  eventId: string,
  eventSlug?: string | null,
): Promise<string | null> {
  const existing = await prisma.supportQueue.findUnique({
    where: { eventId_slug: { eventId, slug: SPONSORS_QUEUE_SLUG } },
    select: { id: true },
  });
  if (existing) return existing.id;
  await ensureDefaultSupportQueues(eventId, { eventSlug: eventSlug ?? null });
  const created = await prisma.supportQueue.findUnique({
    where: { eventId_slug: { eventId, slug: SPONSORS_QUEUE_SLUG } },
    select: { id: true },
  });
  return created?.id ?? null;
}

/**
 * Sender → every open EVENT_SPONSOR deal across all events.
 *
 * Open = effective pipeline stage in CRM_PIPELINE_FORECAST_STAGES
 * (LEAD…COMMITTED). PAID is closed-won and LOST is closed-lost — the same
 * exclusion list revenue/forecast code already uses. Does not create
 * contacts or EventSponsor rows.
 */
export async function resolveOpenSponsorshipDealsForSender(
  fromEmail: string,
): Promise<Array<{ eventId: string; eventSponsorId: string }>> {
  const email = normalizeCrmEmail(fromEmail);
  if (!email) return [];

  const organizationId = await getSiteOrganizationId();
  if (!organizationId) return [];

  const contact = await prisma.crmContact.findUnique({
    where: { organizationId_email: { organizationId, email } },
    select: {
      id: true,
      links: {
        where: { subjectKind: 'EVENT_SPONSOR' },
        select: { subjectId: true, eventId: true },
      },
    },
  });
  if (!contact || contact.links.length === 0) return [];

  const sponsorIds = [...new Set(contact.links.map((l) => l.subjectId))];
  const sponsors = await prisma.eventSponsor.findMany({
    where: { id: { in: sponsorIds } },
    select: {
      id: true,
      eventId: true,
      paid: true,
      pipelineStage: true,
    },
  });
  const byId = new Map(sponsors.map((s) => [s.id, s]));

  const open: Array<{ eventId: string; eventSponsorId: string }> = [];
  const seenEvents = new Set<string>();
  for (const link of contact.links) {
    const row = byId.get(link.subjectId);
    if (!row) continue;
    if (!isOpenSponsorshipDeal(row)) continue;
    if (seenEvents.has(row.eventId)) continue;
    seenEvents.add(row.eventId);
    open.push({ eventId: row.eventId, eventSponsorId: row.id });
  }
  return open;
}

export async function resolveEventAndQueue(input: {
  toAddresses: string[];
  fromEmail: string | null;
  subject: string | null;
  now?: Date;
}): Promise<{ eventId: string; queueId: string; via: NewMailRouteVia } | null> {
  const queues = await prisma.supportQueue.findMany({
    where: { inboundAddress: { not: null } },
    select: { id: true, eventId: true, inboundAddress: true },
  });
  const allowedDomains = receivingDomainsFromInboundAddresses(
    queues.map((q) => q.inboundAddress),
    [process.env.SUPPORT_INBOUND_DOMAIN],
  );

  // 1) sponsors+<event-slug>@<receiving-domain> recipient.
  const plusSlug = firstSponsorsPlusEventSlug(
    input.toAddresses,
    allowedDomains,
  );
  if (plusSlug) {
    const event = await prisma.event.findUnique({
      where: { slug: plusSlug },
      select: { id: true, slug: true },
    });
    if (event) {
      const queueId = await getSponsorsQueueId(event.id, event.slug);
      if (queueId) {
        return {
          eventId: event.id,
          queueId,
          via: 'sponsors_plus_slug',
        };
      }
    }
  }

  // 2) Sender maps to exactly one open sponsorship deal.
  if (input.fromEmail) {
    const deals = await resolveOpenSponsorshipDealsForSender(input.fromEmail);
    if (deals.length === 1) {
      const deal = deals[0];
      const queueId = await getSponsorsQueueId(deal.eventId);
      if (queueId) {
        return {
          eventId: deal.eventId,
          queueId,
          via: 'unique_open_deal',
        };
      }
    }
  }

  // 3) Exact queue inboundAddress match (generic inbox alias). After plus-tag
  // and unique-deal so a generic mailbox cannot steal a more specific match.
  const byAddr = matchQueueByInboundAddress(queues, input.toAddresses);
  if (byAddr) {
    return {
      eventId: byAddr.eventId,
      queueId: byAddr.id,
      via: 'inbound_address',
    };
  }

  // 4) TO_ADDRESS routing rules across events (first match by priority).
  const toRules = await prisma.queueRoutingRule.findMany({
    where: { enabled: true, matchKind: 'TO_ADDRESS' },
    orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      eventId: true,
      queueId: true,
      matchKind: true,
      matchValue: true,
      priority: true,
      enabled: true,
    },
  });
  for (const rule of toRules) {
    const decision = selectRoutingQueue(
      [rule as RoutingRuleInput],
      {
        toAddresses: input.toAddresses,
        fromEmail: input.fromEmail,
        subject: input.subject,
      },
      null,
    );
    if (decision.kind === 'rule') {
      return {
        eventId: rule.eventId,
        queueId: decision.queueId,
        via: 'to_address_rule',
      };
    }
  }

  // 5) Organization.sponsorshipInboxEventId.
  const organizationId = await getSiteOrganizationId();
  if (organizationId) {
    const org = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        sponsorshipInboxEventId: true,
        sponsorshipInboxEvent: { select: { id: true, slug: true } },
      },
    });
    const dest = org?.sponsorshipInboxEvent;
    if (dest) {
      const queueId = await getSponsorsQueueId(dest.id, dest.slug);
      if (queueId) {
        return {
          eventId: dest.id,
          queueId,
          via: 'sponsorship_inbox_event',
        };
      }
    }
  }

  // 6) Exactly one eligible current/upcoming Event.
  const now = input.now ?? new Date();
  const eligible = await prisma.event.findMany({
    where: eligibleCurrentUpcomingWhere(now),
    select: { id: true, slug: true },
    take: 3,
  });
  if (eligible.length === 1) {
    const event = eligible[0];
    const queueId = await getSponsorsQueueId(event.id, event.slug);
    if (queueId) {
      return {
        eventId: event.id,
        queueId,
        via: 'single_current_upcoming',
      };
    }
  }

  // 7) Fail closed — never the old sole-default-event shortcut.
  return null;
}

/** Vias that already picked the Sponsors queue; do not let event rules steal. */
export const SPONSORS_LOCKED_ROUTE_VIAS: ReadonlySet<NewMailRouteVia> = new Set([
  'sponsors_plus_slug',
  'unique_open_deal',
  'sponsorship_inbox_event',
  'single_current_upcoming',
]);

/** Use subject-line event-name matches only as UI suggestions, never as automatic routing evidence. */
export function suggestEventIdFromSubject(
  subject: string | null | undefined,
  events: ReadonlyArray<{ id: string; name: string }>,
): string | null {
  const hay = (subject ?? '').trim().toLowerCase();
  if (!hay) return null;
  const hits = events.filter((e) => {
    const name = e.name.trim().toLowerCase();
    return name.length >= 3 && hay.includes(name);
  });
  return hits.length === 1 ? hits[0].id : null;
}
