/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Prefer the primary OrgPartnerContact, falling back to embedded legacy contact fields; primary
 * writes also refresh those fields for old readers.
 */

import type { OrgPartnerContact, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  normalizeContactEmail,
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

export async function revokeSponsorContactInvites(tx: Tx, sponsorId: string, email: string, options?: { clearFormerBinding?: boolean }) {
  const normalized = normalizeContactEmail(email);
  if (!normalized) return;
  const grants = await tx.partnerOnboardingInvite.findMany({
    where: { sponsorId }, select: { id: true, email: true, clerkUserId: true },
  });
  const matching = grants.filter(grant => normalizeContactEmail(grant.email) === normalized);
  await tx.partnerOnboardingInvite.updateMany({
    where: { id: { in: matching.map(grant => grant.id) }, status: { in: ["PENDING", "REDEEMED"] } },
    data: { status: "REVOKED", revokedAt: new Date() },
  });
  const sponsor = await tx.sponsor.findUnique({ where: { id: sponsorId }, select: { clerkUserId: true, contactEmail: true } });
  if (sponsor?.clerkUserId && (matching.some(grant => grant.clerkUserId === sponsor.clerkUserId) ||
      (!grants.some(grant => grant.clerkUserId === sponsor.clerkUserId) && normalizeContactEmail(sponsor.contactEmail) === normalized) ||
      (options?.clearFormerBinding && normalizeContactEmail(sponsor.contactEmail) === normalized))) {
    await tx.sponsor.updateMany({ where: { id: sponsorId, clerkUserId: sponsor.clerkUserId }, data: { clerkUserId: null } });
  }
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
  },
  db?: Prisma.TransactionClient
): Promise<ContactMutationResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) throw new Error(parsed.error);

  const run = async (tx: Prisma.TransactionClient) => {
    const existing = await tx.orgPartnerContact.findMany({
      where: parentWhere(parent),
      select: { email: true },
    });
    if (parent.kind === "sponsor" && existing.length === 0) {
      const legacy = await tx.sponsor.findUnique({ where: { id: parent.id }, select: { contactEmail: true } });
      if (legacy && normalizeContactEmail(legacy.contactEmail) !== parsed.value.email) await revokeSponsorContactInvites(tx, parent.id, legacy.contactEmail);
    }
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
  };
  return db ? run(db) : prisma.$transaction(run);
}

export async function updateOrgPartnerContact(
  parent: OrgPartnerParentRef,
  contactId: string,
  input: {
    name?: string | null;
    email?: string | null;
    role?: string | null;
    isPrimary?: boolean;
  },
  db?: Prisma.TransactionClient
): Promise<ContactMutationResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) throw new Error(parsed.error);

  const run = async (tx: Prisma.TransactionClient) => {
    const current = await tx.orgPartnerContact.findFirst({
      where: { id: contactId, ...parentWhere(parent) },
    });
    if (!current) throw new Error("Contact not found");
    if (parent.kind === "sponsor" && normalizeContactEmail(current.email) !== parsed.value.email) {
      await revokeSponsorContactInvites(tx, parent.id, current.email);
    }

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
  };
  return db ? run(db) : prisma.$transaction(run);
}

export async function deleteOrgPartnerContact(
  parent: OrgPartnerParentRef,
  contactId: string,
  db?: Prisma.TransactionClient
): Promise<{ promotedId: string | null }> {
  const run = async (tx: Prisma.TransactionClient) => {
    const current = await tx.orgPartnerContact.findFirst({
      where: { id: contactId, ...parentWhere(parent) },
    });
    if (!current) throw new Error("Contact not found");
    if (parent.kind === "sponsor") await revokeSponsorContactInvites(tx, parent.id, current.email);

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
  };
  return db ? run(db) : prisma.$transaction(run);
}

export type { ParsedOrgPartnerContactInput };
