/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * CRM auto-link for inbound support cases (#877):
 * fromEmail → CrmContact (org natural key) → prefer event-scoped
 * CrmContactLink → attach SupportCase.subjectKind + subjectId.
 *
 * Does not create contacts (read-only linkage). Preference order when
 * multiple links exist for the event:
 *   EVENT_SPONSOR → SPONSOR_CONTACT → REGISTRATION → SPEAKER →
 *   PARTNER → VENDOR → VOLUNTEER → any other.
 */

import type { CrmSubjectKind } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getSiteOrganizationId } from '@/lib/crm/contact-spine';
import { normalizeCrmEmail } from '@/lib/crm/local-core';

const LINK_PREFERENCE: readonly CrmSubjectKind[] = [
  'EVENT_SPONSOR',
  'SPONSOR_CONTACT',
  'REGISTRATION',
  'SPEAKER',
  'PARTNER',
  'VENDOR',
  'VOLUNTEER',
] as const;

export type CrmCaseLink = {
  contactId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
};

function rankKind(kind: CrmSubjectKind): number {
  const i = LINK_PREFERENCE.indexOf(kind);
  return i === -1 ? LINK_PREFERENCE.length : i;
}

/**
 * Resolve the best CRM subject to attach to a new SupportCase for this sender.
 */
export async function resolveCrmLinkForSender(input: {
  eventId: string;
  fromEmail: string;
}): Promise<CrmCaseLink | null> {
  const email = normalizeCrmEmail(input.fromEmail);
  if (!email) return null;

  const organizationId = await getSiteOrganizationId();
  if (!organizationId) return null;

  const contact = await prisma.crmContact.findUnique({
    where: {
      organizationId_email: { organizationId, email },
    },
    select: {
      id: true,
      links: {
        where: {
          OR: [{ eventId: input.eventId }, { eventId: null }],
        },
        select: {
          subjectKind: true,
          subjectId: true,
          eventId: true,
        },
      },
    },
  });

  if (!contact || contact.links.length === 0) return null;

  // Prefer links scoped to this event over org-wide (eventId null).
  const sorted = [...contact.links].sort((a, b) => {
    const eventScore =
      (a.eventId === input.eventId ? 0 : 1) -
      (b.eventId === input.eventId ? 0 : 1);
    if (eventScore !== 0) return eventScore;
    return rankKind(a.subjectKind) - rankKind(b.subjectKind);
  });

  const best = sorted[0];
  return {
    contactId: contact.id,
    subjectKind: best.subjectKind,
    subjectId: best.subjectId,
  };
}
