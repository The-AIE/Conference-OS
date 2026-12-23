/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";

import { prisma } from "@/lib/db";
import {
  CRM_ROLE_LABELS,
  isCrmSubjectKind,
  personDisplayName,
  resolvePipelineStage,
  type CrmSubjectKindValue,
} from "@/lib/crm/local-core";
import {
  PRIMARY_CONTACTS_SELECT,
  primaryFromSponsor,
} from "@/lib/org-partner-contacts";

export interface CrmSubjectDetail {
  kind: CrmSubjectKindValue;
  id: string;
  name: string;
  email: string | null;
  organization: string | null;
  roles: string[];
  extra: Record<string, string | null | undefined>;
}

export async function resolveCrmSubject(
  eventId: string,
  kind: string,
  id: string,
): Promise<CrmSubjectDetail | null> {
  if (!isCrmSubjectKind(kind)) return null;

  switch (kind) {
    case "REGISTRATION": {
      const r = await prisma.registration.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          organization: true,
          jobTitle: true,
          phone: true,
          status: true,
          checkInAt: true,
        },
      });
      if (!r) return null;
      return {
        kind,
        id: r.id,
        name: personDisplayName(r),
        email: r.email,
        organization: r.organization,
        roles: [CRM_ROLE_LABELS.REGISTRATION],
        extra: {
          jobTitle: r.jobTitle,
          phone: r.phone,
          status: r.status,
          checkInAt: r.checkInAt?.toISOString() ?? null,
        },
      };
    }
    case "SPEAKER": {
      const s = await prisma.cfpSubmission.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          organization: true,
          jobTitle: true,
          status: true,
          talkTitle: true,
        },
      });
      if (!s) return null;
      return {
        kind,
        id: s.id,
        name: personDisplayName(s),
        email: s.email,
        organization: s.organization,
        roles: [CRM_ROLE_LABELS.SPEAKER],
        extra: {
          jobTitle: s.jobTitle,
          status: s.status,
          talkTitle: s.talkTitle,
        },
      };
    }
    case "SPONSOR_CONTACT": {
      const sponsor = await prisma.sponsor.findFirst({
        where: {
          id,
          events: { some: { eventId } },
        },
        select: {
          id: true,
          companyName: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
          ...PRIMARY_CONTACTS_SELECT,
        },
      });
      if (!sponsor) return null;
      const primary = primaryFromSponsor(sponsor);
      return {
        kind,
        id: sponsor.id,
        name: primary.name || sponsor.companyName,
        email: primary.email,
        organization: sponsor.companyName,
        roles: [CRM_ROLE_LABELS.SPONSOR_CONTACT],
        extra: {
          phone: sponsor.contactPhone,
          website: sponsor.website,
        },
      };
    }
    case "EVENT_SPONSOR": {
      const es = await prisma.eventSponsor.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          paid: true,
          invoiceSentDate: true,
          invoiceReference: true,
          pipelineStage: true,
          pipelineAmountCents: true,
          expectedCloseAt: true,
          notes: true,
          boothNumber: true,
          sponsor: {
            select: {
              companyName: true,
              contactName: true,
              contactEmail: true,
              ...PRIMARY_CONTACTS_SELECT,
            },
          },
          tier: { select: { name: true } },
        },
      });
      if (!es) return null;
      const stage = resolvePipelineStage({
        paid: es.paid,
        pipelineStage: es.pipelineStage,
      });
      return {
        kind,
        id: es.id,
        name: es.sponsor.companyName,
        email: primaryFromSponsor(es.sponsor).email,
        organization: es.sponsor.companyName,
        roles: [CRM_ROLE_LABELS.EVENT_SPONSOR],
        extra: {
          contactName: primaryFromSponsor(es.sponsor).name,
          tier: es.tier.name,
          stage,
          paid: es.paid ? "yes" : "no",
          invoiceSentDate: es.invoiceSentDate?.toISOString().slice(0, 10) ?? null,
          invoiceReference: es.invoiceReference ?? null,
          amountCents:
            es.pipelineAmountCents != null
              ? String(es.pipelineAmountCents)
              : null,
          expectedCloseAt: es.expectedCloseAt?.toISOString() ?? null,
          boothNumber: es.boothNumber,
          notes: es.notes,
        },
      };
    }
    case "PARTNER": {
      // Scope to contacts linked to this event (or self-linked PARTNER for import).
      const contact = await prisma.crmContact.findFirst({
        where: {
          id,
          OR: [
            {
              links: {
                some: { eventId, subjectKind: "PARTNER", subjectId: id },
              },
            },
            { links: { some: { eventId } } },
          ],
        },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          companyName: true,
          jobTitle: true,
          phone: true,
          isProspect: true,
          tags: true,
          roleHints: true,
        },
      });
      if (!contact) return null;
      return {
        kind,
        id: contact.id,
        name: personDisplayName(contact),
        email: contact.email,
        organization: contact.companyName,
        roles: [CRM_ROLE_LABELS.PARTNER],
        extra: {
          jobTitle: contact.jobTitle,
          phone: contact.phone,
          isProspect: contact.isProspect ? "yes" : "no",
          tags: contact.tags.join(", ") || null,
          roleHints: contact.roleHints.join(", ") || null,
        },
      };
    }
    case "VENDOR": {
      const v = await prisma.vendor.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          name: true,
          contactName: true,
          contactEmail: true,
          contactPhone: true,
          website: true,
          notes: true,
        },
      });
      if (!v) return null;
      return {
        kind,
        id: v.id,
        name: v.contactName || v.name,
        email: v.contactEmail,
        organization: v.name,
        roles: [CRM_ROLE_LABELS.VENDOR],
        extra: {
          phone: v.contactPhone,
          website: v.website,
          notes: v.notes,
        },
      };
    }
    case "VOLUNTEER": {
      const v = await prisma.volunteerSignup.findFirst({
        where: { id, eventId },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          notes: true,
          need: { select: { title: true } },
        },
      });
      if (!v) return null;
      return {
        kind,
        id: v.id,
        name: v.name,
        email: v.email,
        organization: null,
        roles: [CRM_ROLE_LABELS.VOLUNTEER],
        extra: {
          phone: v.phone,
          status: v.status,
          shift: v.need.title,
          notes: v.notes,
        },
      };
    }
    default:
      return null;
  }
}
