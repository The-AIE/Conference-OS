/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { getSiteOrganizationId } from "@/lib/crm/contact-spine";
import {
  CRM_ROLE_LABELS,
  personDisplayName,
  type CrmSubjectKindValue,
} from "@/lib/crm/local-core";
import { prisma } from "@/lib/db";
import type { CrmSubjectKind } from "@prisma/client";

export interface CrmContactRoleHistoryContactDto {
  id: string;
  email: string;
  name: string;
  companyName: string | null;
  isProspect: boolean;
  tags: string[];
  roleHints: string[];
}

export interface CrmContactRoleHistoryRoleDto {
  linkId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  roleLabel: string;
  eventId: string | null;
  eventName: string | null;
  eventSlug: string | null;
  eventStart: string | null;
  eventEnd: string | null;
  linkedAt: string;
}

export type CrmContactRoleHistoryResult =
  | {
      available: false;
      contact: null;
      roles: readonly [];
      reason: string;
    }
  | {
      available: true;
      contact: null;
      roles: readonly [];
      reason: string;
    }
  | {
      available: true;
      contact: CrmContactRoleHistoryContactDto;
      roles: CrmContactRoleHistoryRoleDto[];
    };

/**
 * Cross-event role history for an org-scoped contact spine id.
 */
export async function getCrmContactRoleHistory(
  contactId: string,
): Promise<CrmContactRoleHistoryResult> {
  const organizationId = await getSiteOrganizationId();
  if (!organizationId) {
    return {
      available: false,
      contact: null,
      roles: [] as const,
      reason: "Organization / contact spine not configured",
    };
  }

  const contact = await prisma.crmContact.findFirst({
    where: { id: contactId, organizationId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      companyName: true,
      isProspect: true,
      tags: true,
      roleHints: true,
      links: {
        select: {
          id: true,
          eventId: true,
          subjectKind: true,
          subjectId: true,
          createdAt: true,
          event: {
            select: {
              id: true,
              name: true,
              slug: true,
              startDate: true,
              endDate: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!contact) {
    return {
      available: true,
      contact: null,
      roles: [] as const,
      reason: "Contact not found",
    };
  }

  return {
    available: true,
    contact: {
      id: contact.id,
      email: contact.email,
      name: personDisplayName(contact),
      companyName: contact.companyName,
      isProspect: contact.isProspect,
      tags: contact.tags,
      roleHints: contact.roleHints,
    },
    roles: contact.links.map((link) => ({
      linkId: link.id,
      subjectKind: link.subjectKind,
      subjectId: link.subjectId,
      roleLabel:
        CRM_ROLE_LABELS[link.subjectKind as CrmSubjectKindValue] ??
        link.subjectKind,
      eventId: link.eventId,
      eventName: link.event?.name ?? null,
      eventSlug: link.event?.slug ?? null,
      eventStart: link.event?.startDate?.toISOString() ?? null,
      eventEnd: link.event?.endDate?.toISOString() ?? null,
      linkedAt: link.createdAt.toISOString(),
    })),
  };
}
