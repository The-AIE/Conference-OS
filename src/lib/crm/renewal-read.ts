/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { getSiteOrganizationId } from "@/lib/crm/contact-spine";
import {
  resolvePipelineStage,
  type CrmPipelineStageValue,
} from "@/lib/crm/local-core";
import { prisma } from "@/lib/db";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";

function eventYear(startDate: Date): number {
  return startDate.getUTCFullYear();
}

/**
 * "Which year-A sponsors have not renewed for year-B?" via contact spine when
 * available, else company-name / contact-email fallback across EventSponsor rows.
 *
 * Prefer explicit event IDs; years resolve events by startDate year.
 */
export async function listUnrenewedSponsors(input: {
  priorYear?: number;
  targetYear?: number;
  priorEventId?: string;
  targetEventId?: string;
}): Promise<{
  priorEvents: Array<{ id: string; name: string; slug: string; year: number }>;
  targetEvents: Array<{ id: string; name: string; slug: string; year: number }>;
  unrenewed: Array<{
    companyName: string;
    contactEmail: string | null;
    contactId: string | null;
    matchKey: string;
    priorDeals: Array<{
      eventSponsorId: string;
      eventId: string;
      eventName: string;
      tierName: string;
      stage: CrmPipelineStageValue;
    }>;
  }>;
  matchMode: "contact_spine" | "company_or_email";
  note?: string;
}> {
  const allEvents = await prisma.event.findMany({
    select: {
      id: true,
      name: true,
      slug: true,
      startDate: true,
    },
    orderBy: { startDate: "asc" },
  });

  let priorEvents = allEvents;
  let targetEvents = allEvents;

  if (input.priorEventId) {
    priorEvents = allEvents.filter((e) => e.id === input.priorEventId);
  } else if (input.priorYear != null) {
    priorEvents = allEvents.filter(
      (e) => eventYear(e.startDate) === input.priorYear,
    );
  }

  if (input.targetEventId) {
    targetEvents = allEvents.filter((e) => e.id === input.targetEventId);
  } else if (input.targetYear != null) {
    targetEvents = allEvents.filter(
      (e) => eventYear(e.startDate) === input.targetYear,
    );
  } else if (input.priorYear != null && input.targetYear == null) {
    // Default target = prior + 1 when only priorYear is supplied.
    targetEvents = allEvents.filter(
      (e) => eventYear(e.startDate) === input.priorYear! + 1,
    );
  }

  if (priorEvents.length === 0 || targetEvents.length === 0) {
    return {
      priorEvents: priorEvents.map((e) => ({
        id: e.id,
        name: e.name,
        slug: e.slug,
        year: eventYear(e.startDate),
      })),
      targetEvents: targetEvents.map((e) => ({
        id: e.id,
        name: e.name,
        slug: e.slug,
        year: eventYear(e.startDate),
      })),
      unrenewed: [],
      matchMode: "company_or_email",
      note:
        priorEvents.length === 0
          ? "No prior-year events matched"
          : "No target-year events matched",
    };
  }

  const priorIds = priorEvents.map((e) => e.id);
  const targetIds = new Set(targetEvents.map((e) => e.id));

  const priorDeals = await prisma.eventSponsor.findMany({
    where: { eventId: { in: priorIds }, sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } } },
    select: {
      id: true,
      eventId: true,
      paid: true,
      pipelineStage: true,
      event: { select: { id: true, name: true } },
      tier: { select: { name: true } },
      sponsor: {
        select: {
          id: true,
          companyName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
    },
  });

  const targetDeals = await prisma.eventSponsor.findMany({
    where: { eventId: { in: Array.from(targetIds) }, sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } } },
    select: {
      id: true,
      eventId: true,
      sponsor: {
        select: {
          companyName: true,
          contactEmail: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      },
    },
  });

  const organizationId = await getSiteOrganizationId();
  let matchMode: "contact_spine" | "company_or_email" = "company_or_email";

  // Contact spine: map target deal emails → contact ids that already renewed.
  const renewedContactIds = new Set<string>();
  const renewedKeys = new Set<string>();

  const normCompany = (s: string) =>
    s.trim().toLowerCase().replace(/\s+/g, " ");
  const normEmail = (s: string | null | undefined) =>
    s?.trim().toLowerCase() || null;

  for (const d of targetDeals) {
    const email = normEmail(primaryFromSponsor(d.sponsor).email);
    if (email) renewedKeys.add(`email:${email}`);
    renewedKeys.add(`company:${normCompany(d.sponsor.companyName)}`);
  }

  if (organizationId) {
    matchMode = "contact_spine";
    const targetEmails = targetDeals
      .map((d) => normEmail(primaryFromSponsor(d.sponsor).email))
      .filter((e): e is string => Boolean(e));
    if (targetEmails.length > 0) {
      const contacts = await prisma.crmContact.findMany({
        where: {
          organizationId,
          email: { in: targetEmails },
        },
        select: { id: true, email: true },
      });
      for (const c of contacts) renewedContactIds.add(c.id);
    }

    // Also treat EVENT_SPONSOR links on target events as renewed.
    const renewedLinks = await prisma.crmContactLink.findMany({
      where: {
        eventId: { in: Array.from(targetIds) },
        subjectKind: "EVENT_SPONSOR",
      },
      select: { contactId: true, subjectId: true },
    });
    const liveSponsorIds = new Set(
      (
        await prisma.eventSponsor.findMany({
          where: {
            id: { in: renewedLinks.map((link) => link.subjectId) },
            sponsor: { NOT: { contactEmail: { endsWith: "@tombstone.invalid" } } },
          },
          select: { id: true },
        })
      ).map((row) => row.id),
    );
    for (const l of renewedLinks) {
      if (liveSponsorIds.has(l.subjectId)) renewedContactIds.add(l.contactId);
    }
  }

  // Resolve prior deal → contactId when possible.
  const priorEmails = priorDeals
    .map((d) => normEmail(primaryFromSponsor(d.sponsor).email))
    .filter((e): e is string => Boolean(e));
  const emailToContact = new Map<string, string>();
  if (organizationId && priorEmails.length > 0) {
    const contacts = await prisma.crmContact.findMany({
      where: { organizationId, email: { in: priorEmails } },
      select: { id: true, email: true },
    });
    for (const c of contacts) emailToContact.set(c.email, c.id);
  }

  type UnrenewedRow = {
    companyName: string;
    contactEmail: string | null;
    contactId: string | null;
    matchKey: string;
    priorDeals: Array<{
      eventSponsorId: string;
      eventId: string;
      eventName: string;
      tierName: string;
      stage: CrmPipelineStageValue;
    }>;
  };

  const byKey = new Map<string, UnrenewedRow>();

  for (const d of priorDeals) {
    const email = normEmail(primaryFromSponsor(d.sponsor).email);
    const contactId = email ? (emailToContact.get(email) ?? null) : null;
    const companyKey = `company:${normCompany(d.sponsor.companyName)}`;
    const emailKey = email ? `email:${email}` : null;

    const renewedViaContact =
      contactId != null && renewedContactIds.has(contactId);
    const renewedViaKey =
      renewedKeys.has(companyKey) ||
      (emailKey != null && renewedKeys.has(emailKey));

    if (renewedViaContact || renewedViaKey) continue;

    const matchKey = contactId
      ? `contact:${contactId}`
      : (emailKey ?? companyKey);

    const stage = resolvePipelineStage({
      paid: d.paid,
      pipelineStage: d.pipelineStage,
    });
    const dealRow = {
      eventSponsorId: d.id,
      eventId: d.eventId,
      eventName: d.event.name,
      tierName: d.tier.name,
      stage,
    };

    const existing = byKey.get(matchKey);
    if (existing) {
      existing.priorDeals.push(dealRow);
    } else {
      byKey.set(matchKey, {
        companyName: d.sponsor.companyName,
        contactEmail: primaryFromSponsor(d.sponsor).email,
        contactId,
        matchKey,
        priorDeals: [dealRow],
      });
    }
  }

  return {
    priorEvents: priorEvents.map((e) => ({
      id: e.id,
      name: e.name,
      slug: e.slug,
      year: eventYear(e.startDate),
    })),
    targetEvents: targetEvents.map((e) => ({
      id: e.id,
      name: e.name,
      slug: e.slug,
      year: eventYear(e.startDate),
    })),
    unrenewed: Array.from(byKey.values()).sort((a, b) =>
      a.companyName.localeCompare(b.companyName),
    ),
    matchMode,
    note:
      matchMode === "contact_spine"
        ? "Matched via CrmContact spine (email) with company/email fallback"
        : "Contact spine unavailable — matched by company name / contact email",
  };
}
