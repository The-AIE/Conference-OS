/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import type { CrmSubjectKind } from "@prisma/client";
import {
  crmNameCollision,
  normalizeCrmEmail,
  personDisplayName,
} from "@/lib/crm/local-core";
import { enrichCrmContactSafe } from "@/lib/crm/enrichment";

/**
 * Resolve the singleton Organization row for this deployment.
 * Contact spine is org-scoped (one org per ConferenceOS instance).
 */
export async function getSiteOrganizationId(): Promise<string | null> {
  const org = await prisma.organization.findFirst({
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  return org?.id ?? null;
}

export type EnsureContactInput = {
  organizationId: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
  source?: string | null;
  isProspect?: boolean;
  tags?: string[];
  roleHints?: string[];
  /** When true, do not create — only return existing or collision. */
  dryRun?: boolean;
};

export type EnsureContactResult =
  | { status: "created" | "existing" | "updated"; contactId: string }
  | {
      status: "collision";
      contactId: string;
      reason: string;
    }
  | { status: "invalid_email" };

/**
 * Find-or-create CrmContact by org+email. NEVER auto-merges on name collision.
 */
export async function ensureCrmContact(
  input: EnsureContactInput,
): Promise<EnsureContactResult> {
  const email = normalizeCrmEmail(input.email);
  if (!email) return { status: "invalid_email" };

  const existing = await prisma.crmContact.findUnique({
    where: {
      organizationId_email: {
        organizationId: input.organizationId,
        email,
      },
    },
  });

  if (existing) {
    if (
      crmNameCollision(existing, {
        firstName: input.firstName,
        lastName: input.lastName,
        companyName: input.companyName,
      })
    ) {
      return {
        status: "collision",
        contactId: existing.id,
        reason: `Collision: existing "${personDisplayName(existing)}" vs incoming "${personDisplayName(
          {
            firstName: input.firstName,
            lastName: input.lastName,
            companyName: input.companyName,
            email,
          },
        )}"`,
      };
    }

    if (input.dryRun) {
      return { status: "existing", contactId: existing.id };
    }

    // Non-destructive enrich: fill blanks + merge tags/hints.
    const tags = Array.from(
      new Set([...(existing.tags ?? []), ...(input.tags ?? [])]),
    ).slice(0, 40);
    const roleHints = Array.from(
      new Set([...(existing.roleHints ?? []), ...(input.roleHints ?? [])]),
    ).slice(0, 20);

    const data: {
      firstName?: string;
      lastName?: string;
      phone?: string;
      companyName?: string;
      jobTitle?: string;
      tags?: string[];
      roleHints?: string[];
      isProspect?: boolean;
    } = {};
    if (!existing.firstName && input.firstName) data.firstName = input.firstName;
    if (!existing.lastName && input.lastName) data.lastName = input.lastName;
    if (!existing.phone && input.phone) data.phone = input.phone;
    if (!existing.companyName && input.companyName) {
      data.companyName = input.companyName;
    }
    if (!existing.jobTitle && input.jobTitle) data.jobTitle = input.jobTitle;
    if (tags.length !== (existing.tags?.length ?? 0)) data.tags = tags;
    if (roleHints.length !== (existing.roleHints?.length ?? 0)) {
      data.roleHints = roleHints;
    }
    // Once someone has a non-prospect link path, keep isProspect false.
    if (existing.isProspect && input.isProspect === false) {
      data.isProspect = false;
    }

    if (Object.keys(data).length > 0) {
      await prisma.crmContact.update({
        where: { id: existing.id },
        data,
      });
      return { status: "updated", contactId: existing.id };
    }
    return { status: "existing", contactId: existing.id };
  }

  if (input.dryRun) {
    return { status: "created", contactId: "dry-run" };
  }

  const created = await prisma.crmContact.create({
    data: {
      organizationId: input.organizationId,
      email,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      phone: input.phone ?? null,
      companyName: input.companyName ?? null,
      jobTitle: input.jobTitle ?? null,
      source: input.source ?? null,
      isProspect: input.isProspect ?? false,
      tags: input.tags ?? [],
      roleHints: input.roleHints ?? [],
    },
    select: { id: true },
  });
  // #1250: every new contact is enriched in the DB (provider is a stub today).
  // Safe wrapper never throws into the create path.
  await enrichCrmContactSafe(created.id);
  return { status: "created", contactId: created.id };
}

/**
 * Link a contact to a subject row. Idempotent on unique (contact, kind, id).
 */
export async function ensureCrmContactLink(input: {
  contactId: string;
  eventId?: string | null;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  dryRun?: boolean;
}): Promise<"created" | "existing"> {
  const existing = await prisma.crmContactLink.findUnique({
    where: {
      contactId_subjectKind_subjectId: {
        contactId: input.contactId,
        subjectKind: input.subjectKind,
        subjectId: input.subjectId,
      },
    },
    select: { id: true },
  });
  if (existing) return "existing";
  if (input.dryRun) return "created";
  await prisma.crmContactLink.create({
    data: {
      contactId: input.contactId,
      eventId: input.eventId ?? null,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
    },
  });
  return "created";
}

/**
 * After a registration/sponsorship lands, attach it to the org contact for
 * that email so imported prospects and later transactions share one identity.
 */
export async function linkSubjectToContactByEmail(input: {
  email: string | null | undefined;
  eventId: string;
  subjectKind: CrmSubjectKind;
  subjectId: string;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  phone?: string | null;
  source?: string;
}): Promise<{ contactId: string | null; status: string }> {
  const organizationId = await getSiteOrganizationId();
  if (!organizationId) {
    return { contactId: null, status: "no_organization" };
  }

  const ensured = await ensureCrmContact({
    organizationId,
    email: input.email ?? "",
    firstName: input.firstName,
    lastName: input.lastName,
    companyName: input.companyName,
    phone: input.phone,
    source: input.source ?? "transaction",
    // Becoming a real subject clears pure-prospect isolation for consent flows.
    isProspect: false,
  });

  if (ensured.status === "invalid_email") {
    return { contactId: null, status: "invalid_email" };
  }
  if (ensured.status === "collision") {
    // Still try to link — same email is the identity; collision is name review.
    await ensureCrmContactLink({
      contactId: ensured.contactId,
      eventId: input.eventId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
    });
    return { contactId: ensured.contactId, status: "collision_linked" };
  }

  await ensureCrmContactLink({
    contactId: ensured.contactId,
    eventId: input.eventId,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
  });
  return { contactId: ensured.contactId, status: ensured.status };
}

/**
 * Prospects must not enter AttendeeConsent-gated attendee flows.
 * Returns true when the only CRM identity for this email is an unlinked
 * prospect (isProspect, no REGISTRATION link).
 */
export async function isOutreachOnlyProspectEmail(
  email: string | null | undefined,
): Promise<boolean> {
  const organizationId = await getSiteOrganizationId();
  const normalized = normalizeCrmEmail(email);
  if (!organizationId || !normalized) return false;

  const contact = await prisma.crmContact.findUnique({
    where: {
      organizationId_email: { organizationId, email: normalized },
    },
    select: {
      isProspect: true,
      links: {
        where: { subjectKind: "REGISTRATION" },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!contact) return false;
  return contact.isProspect && contact.links.length === 0;
}
