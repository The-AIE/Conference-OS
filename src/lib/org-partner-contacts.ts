/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1221 Sponsor / community-partner contacts.
 *
 * Dual-read: prefer the primary row on OrgPartnerContact; fall back to the
 * parent's embedded contactName/contactEmail so pre-backfill (zero-contact)
 * parents keep working. Dual-write: creating or promoting a primary also
 * refreshes the embedded columns so old readers stay consistent.
 */

import type { OrgPartnerContact, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  decideIsPrimaryOnCreate,
  evaluatePrimaryDeletion,
  findDuplicateEmailWarning,
  parseOrgPartnerContactInput,
  primarySlotFields,
  resolvePrimaryContact,
  type OrgPartnerContactView,
  type OrgPartnerParentRef,
  type ParsedOrgPartnerContactInput,
  type PrimaryContactView,
} from "@/lib/org-partner-contacts-core";

export {
  ORG_PARTNER_CONTACT_ROLES,
  ONLY_CONTACT_DELETE_ERROR,
  findDuplicateEmailWarning,
  normalizeContactEmail,
  parseOrgPartnerContactInput,
  planEmbeddedPrimaryContact,
  planOrgPartnerContactBackfill,
  resolvePrimaryContact,
  type OrgPartnerContactRole as OrgPartnerContactRoleName,
  type OrgPartnerParentKind,
  type OrgPartnerParentRef,
  type PrimaryContactView,
} from "@/lib/org-partner-contacts-core";

export const PRIMARY_CONTACTS_SELECT = {
  contacts: {
    where: { isPrimary: true },
    take: 1,
    orderBy: { createdAt: "asc" as const },
    select: { name: true, email: true, isPrimary: true },
  },
} as const;

export const ALL_CONTACTS_INCLUDE = {
  contacts: {
    orderBy: [{ isPrimary: "desc" as const }, { createdAt: "asc" as const }],
  },
};

export type { OrgPartnerContactView } from "@/lib/org-partner-contacts-core";

export type ContactMutationResult = {
  contact: OrgPartnerContactView;
  warning: string | null;
};

type Tx = Prisma.TransactionClient | typeof prisma;

function parentWhere(parent: OrgPartnerParentRef): Prisma.OrgPartnerContactWhereInput {
  return parent.kind === "sponsor"
    ? { sponsorId: parent.id }
    : { affiliateOrganizationId: parent.id };
}

function parentCreateIds(parent: OrgPartnerParentRef): {
  sponsorId?: string;
  affiliateOrganizationId?: string;
} {
  return parent.kind === "sponsor"
    ? { sponsorId: parent.id }
    : { affiliateOrganizationId: parent.id };
}

function toView(row: OrgPartnerContact): OrgPartnerContactView {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    isPrimary: row.isPrimary,
    createdAt: row.createdAt,
  };
}

async function clearPrimarySlots(tx: Tx, parent: OrgPartnerParentRef) {
  await tx.orgPartnerContact.updateMany({
    where: { ...parentWhere(parent), isPrimary: true },
    data: {
      isPrimary: false,
      sponsorPrimaryFor: null,
      affiliatePrimaryFor: null,
    },
  });
}

async function syncEmbeddedPrimary(
  tx: Tx,
  parent: OrgPartnerParentRef,
  contact: { name: string; email: string }
) {
  if (parent.kind === "sponsor") {
    await tx.sponsor.update({
      where: { id: parent.id },
      data: { contactName: contact.name, contactEmail: contact.email },
    });
    return;
  }
  await tx.affiliateOrganization.update({
    where: { id: parent.id },
    data: { contactName: contact.name, contactEmail: contact.email },
  });
}

export function primaryFromSponsor(sponsor: {
  contactName?: string | null;
  contactEmail?: string | null;
  contacts?: Array<{ name: string; email: string; isPrimary: boolean }>;
}): PrimaryContactView {
  return resolvePrimaryContact(sponsor.contacts, {
    name: sponsor.contactName,
    email: sponsor.contactEmail,
  });
}

export function primaryFromPartner(partner: {
  contactName?: string | null;
  contactEmail?: string | null;
  contacts?: Array<{ name: string; email: string; isPrimary: boolean }>;
}): PrimaryContactView {
  return resolvePrimaryContact(partner.contacts, {
    name: partner.contactName,
    email: partner.contactEmail,
  });
}

export async function listOrgPartnerContacts(
  parent: OrgPartnerParentRef
): Promise<OrgPartnerContactView[]> {
  const rows = await prisma.orgPartnerContact.findMany({
    where: parentWhere(parent),
    orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
  });
  return rows.map(toView);
}

/**
 * Create a primary row from embedded columns when the parent has none.
 * Used by write paths so new sponsors/partners are never zero-contact.
 */
export async function ensurePrimaryFromEmbedded(
  parent: OrgPartnerParentRef,
  embedded: { name: string; email: string },
  tx: Tx = prisma
): Promise<OrgPartnerContact | null> {
  const existing = await tx.orgPartnerContact.count({
    where: parentWhere(parent),
  });
  if (existing > 0) {
    return tx.orgPartnerContact.findFirst({
      where: { ...parentWhere(parent), isPrimary: true },
    });
  }
  const parsed = parseOrgPartnerContactInput({
    name: embedded.name,
    email: embedded.email,
    role: "OTHER",
    isPrimary: true,
  });
  if (!parsed.ok) return null;
  const slots = primarySlotFields(parent, true);
  return tx.orgPartnerContact.create({
    data: {
      ...parentCreateIds(parent),
      name: parsed.value.name,
      email: parsed.value.email,
      role: parsed.value.role,
      isPrimary: true,
      sponsorPrimaryFor: slots.sponsorPrimaryFor,
      affiliatePrimaryFor: slots.affiliatePrimaryFor,
    },
  });
}

export async function addOrgPartnerContact(
  parent: OrgPartnerParentRef,
  input: {
    name?: string | null;
    email?: string | null;
    role?: string | null;
    isPrimary?: boolean;
  }
): Promise<ContactMutationResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) throw new Error(parsed.error);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.orgPartnerContact.findMany({
      where: parentWhere(parent),
      select: { email: true },
    });
    const warning = findDuplicateEmailWarning(
      existing.map((c) => c.email),
      parsed.value.email
    );
    const isPrimary = decideIsPrimaryOnCreate(
      existing.length,
      parsed.value.isPrimary
    );
    if (isPrimary) {
      await clearPrimarySlots(tx, parent);
    }
    const slots = primarySlotFields(parent, isPrimary);
    const row = await tx.orgPartnerContact.create({
      data: {
        ...parentCreateIds(parent),
        name: parsed.value.name,
        email: parsed.value.email,
        role: parsed.value.role,
        isPrimary,
        sponsorPrimaryFor: slots.sponsorPrimaryFor,
        affiliatePrimaryFor: slots.affiliatePrimaryFor,
      },
    });
    if (isPrimary) {
      await syncEmbeddedPrimary(tx, parent, parsed.value);
    }
    return { contact: toView(row), warning };
  });
}

export async function updateOrgPartnerContact(
  parent: OrgPartnerParentRef,
  contactId: string,
  input: {
    name?: string | null;
    email?: string | null;
    role?: string | null;
    isPrimary?: boolean;
  }
): Promise<ContactMutationResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) throw new Error(parsed.error);

  return prisma.$transaction(async (tx) => {
    const current = await tx.orgPartnerContact.findFirst({
      where: { id: contactId, ...parentWhere(parent) },
    });
    if (!current) throw new Error("Contact not found");

    const siblings = await tx.orgPartnerContact.findMany({
      where: { ...parentWhere(parent), NOT: { id: contactId } },
      select: { email: true, isPrimary: true },
    });
    const warning = findDuplicateEmailWarning(
      siblings.map((c) => c.email),
      parsed.value.email
    );

    let isPrimary = parsed.value.isPrimary;
    if (current.isPrimary && !isPrimary) {
      // Unchecking the last/only primary is not allowed.
      if (siblings.length === 0) {
        isPrimary = true;
      } else {
        isPrimary = false;
      }
    }
    if (isPrimary) {
      await clearPrimarySlots(tx, parent);
    } else if (current.isPrimary && siblings.length > 0) {
      const decision = evaluatePrimaryDeletion(
        await tx.orgPartnerContact.findMany({
          where: { ...parentWhere(parent), NOT: { id: contactId } },
          select: { id: true, createdAt: true },
        })
      );
      if (decision.ok) {
        const slots = primarySlotFields(parent, true);
        await tx.orgPartnerContact.update({
          where: { id: decision.promoteId },
          data: {
            isPrimary: true,
            sponsorPrimaryFor: slots.sponsorPrimaryFor,
            affiliatePrimaryFor: slots.affiliatePrimaryFor,
          },
        });
      }
    }

    const slots = primarySlotFields(parent, isPrimary);
    const row = await tx.orgPartnerContact.update({
      where: { id: contactId },
      data: {
        name: parsed.value.name,
        email: parsed.value.email,
        role: parsed.value.role,
        isPrimary,
        sponsorPrimaryFor: slots.sponsorPrimaryFor,
        affiliatePrimaryFor: slots.affiliatePrimaryFor,
      },
    });
    if (isPrimary) {
      await syncEmbeddedPrimary(tx, parent, parsed.value);
    }
    return { contact: toView(row), warning };
  });
}

export async function deleteOrgPartnerContact(
  parent: OrgPartnerParentRef,
  contactId: string
): Promise<{ promotedId: string | null }> {
  return prisma.$transaction(async (tx) => {
    const current = await tx.orgPartnerContact.findFirst({
      where: { id: contactId, ...parentWhere(parent) },
    });
    if (!current) throw new Error("Contact not found");

    const remaining = await tx.orgPartnerContact.findMany({
      where: { ...parentWhere(parent), NOT: { id: contactId } },
      select: { id: true, createdAt: true, name: true, email: true },
    });

    if (current.isPrimary) {
      const decision = evaluatePrimaryDeletion(remaining);
      if (!decision.ok) throw new Error(decision.error);
      await tx.orgPartnerContact.delete({ where: { id: contactId } });
      const slots = primarySlotFields(parent, true);
      const promoted = await tx.orgPartnerContact.update({
        where: { id: decision.promoteId },
        data: {
          isPrimary: true,
          sponsorPrimaryFor: slots.sponsorPrimaryFor,
          affiliatePrimaryFor: slots.affiliatePrimaryFor,
        },
      });
      await syncEmbeddedPrimary(tx, parent, {
        name: promoted.name,
        email: promoted.email,
      });
      return { promotedId: promoted.id };
    }

    await tx.orgPartnerContact.delete({ where: { id: contactId } });
    return { promotedId: null };
  });
}

export type { ParsedOrgPartnerContactInput };
