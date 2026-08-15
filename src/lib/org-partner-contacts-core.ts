/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #1221 multi-contact sponsors / community partners.
 * No Prisma, no I/O — backfill planning and primary-enforcement live here
 * so the focused suite can run without a database.
 */

export const ORG_PARTNER_CONTACT_ROLES = [
  "BILLING",
  "SIGNATORY",
  "MARKETING",
  "ONSITE",
  "OTHER",
] as const;

export type OrgPartnerContactRole = (typeof ORG_PARTNER_CONTACT_ROLES)[number];

export type OrgPartnerParentKind = "sponsor" | "partner";

export type OrgPartnerParentRef = {
  kind: OrgPartnerParentKind;
  id: string;
};

export type EmbeddedContactSource = {
  parent: OrgPartnerParentRef;
  name: string | null | undefined;
  email: string | null | undefined;
  fallbackName: string;
  existingContactCount: number;
};

export type BackfillContactPlan = {
  parent: OrgPartnerParentRef;
  name: string;
  email: string;
  role: OrgPartnerContactRole;
  isPrimary: true;
  sponsorPrimaryFor: string | null;
  affiliatePrimaryFor: string | null;
};

export type PrimaryContactView = {
  name: string;
  email: string;
};

export type OrgPartnerContactView = {
  id: string;
  name: string;
  email: string;
  role: OrgPartnerContactRole;
  isPrimary: boolean;
  createdAt: Date | string;
};

export const ONLY_CONTACT_DELETE_ERROR =
  "Cannot delete the only contact. Add another contact first, then delete this primary.";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isOrgPartnerContactRole(
  value: string
): value is OrgPartnerContactRole {
  return (ORG_PARTNER_CONTACT_ROLES as readonly string[]).includes(value);
}

export function normalizeContactEmail(
  raw: string | null | undefined
): string | null {
  if (raw == null) return null;
  const email = String(raw).trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return null;
  return email.slice(0, 320);
}

export function primarySlotFields(
  parent: OrgPartnerParentRef,
  isPrimary: boolean
): { sponsorPrimaryFor: string | null; affiliatePrimaryFor: string | null } {
  if (!isPrimary) {
    return { sponsorPrimaryFor: null, affiliatePrimaryFor: null };
  }
  if (parent.kind === "sponsor") {
    return { sponsorPrimaryFor: parent.id, affiliatePrimaryFor: null };
  }
  return { sponsorPrimaryFor: null, affiliatePrimaryFor: parent.id };
}

/**
 * First contact on a parent is always primary. Later creates become
 * primary only when the caller asks.
 */
export function decideIsPrimaryOnCreate(
  existingCount: number,
  requestedPrimary: boolean
): boolean {
  if (existingCount <= 0) return true;
  return requestedPrimary;
}

/**
 * Deleting a primary: promote the oldest remaining sibling, or block when
 * this is the last contact (zero-contact is a pre-backfill state, not a
 * UI-reachable one).
 */
export function evaluatePrimaryDeletion(
  remaining: Array<{ id: string; createdAt: Date | string }>
): { ok: true; promoteId: string } | { ok: false; error: string } {
  if (remaining.length === 0) {
    return { ok: false, error: ONLY_CONTACT_DELETE_ERROR };
  }
  const sorted = [...remaining].sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
  return { ok: true, promoteId: sorted[0].id };
}

/**
 * Duplicate emails on one parent are allowed. Warn, do not block.
 */
export function findDuplicateEmailWarning(
  existingEmails: string[],
  incomingEmail: string,
  options?: { ignoreNormalized?: string | null }
): string | null {
  const incoming = normalizeContactEmail(incomingEmail);
  if (!incoming) return null;
  const ignore = options?.ignoreNormalized ?? null;
  const hit = existingEmails.some((raw) => {
    const email = normalizeContactEmail(raw);
    return Boolean(email) && email === incoming && email !== ignore;
  });
  if (!hit) return null;
  return `Another contact already uses ${incoming}. Duplicate emails are allowed; confirm this is intentional.`;
}

/**
 * Prefer the loaded primary row; fall back to embedded columns so
 * pre-backfill parents (zero contacts) keep working.
 */
export function resolvePrimaryContact(
  contacts:
    | Array<{ name: string; email: string; isPrimary: boolean }>
    | undefined
    | null,
  embedded: { name?: string | null; email?: string | null }
): PrimaryContactView {
  const primary =
    contacts?.find((c) => c.isPrimary) ??
    (contacts && contacts.length > 0 ? contacts[0] : undefined);
  if (primary) {
    return { name: primary.name, email: primary.email };
  }
  return {
    name: embedded.name?.trim() ?? "",
    email: embedded.email?.trim() ?? "",
  };
}

/**
 * Idempotent backfill planner: one primary row from the embedded contact
 * when the parent has no rows yet and a usable email.
 */
export function planEmbeddedPrimaryContact(
  source: EmbeddedContactSource
): BackfillContactPlan | null {
  if (source.existingContactCount > 0) return null;
  const email = normalizeContactEmail(source.email);
  if (!email) return null;
  const name =
    source.name?.trim() || source.fallbackName.trim() || email;
  const slots = primarySlotFields(source.parent, true);
  return {
    parent: source.parent,
    name,
    email,
    role: "OTHER",
    isPrimary: true,
    sponsorPrimaryFor: slots.sponsorPrimaryFor,
    affiliatePrimaryFor: slots.affiliatePrimaryFor,
  };
}

export function planOrgPartnerContactBackfill(input: {
  sponsors: Array<{
    id: string;
    companyName: string;
    contactName: string | null;
    contactEmail: string | null;
    existingContactCount: number;
  }>;
  partners: Array<{
    id: string;
    name: string;
    contactName: string | null;
    contactEmail: string | null;
    existingContactCount: number;
  }>;
}): BackfillContactPlan[] {
  const plans: BackfillContactPlan[] = [];
  for (const sponsor of input.sponsors) {
    const plan = planEmbeddedPrimaryContact({
      parent: { kind: "sponsor", id: sponsor.id },
      name: sponsor.contactName,
      email: sponsor.contactEmail,
      fallbackName: sponsor.companyName,
      existingContactCount: sponsor.existingContactCount,
    });
    if (plan) plans.push(plan);
  }
  for (const partner of input.partners) {
    const plan = planEmbeddedPrimaryContact({
      parent: { kind: "partner", id: partner.id },
      name: partner.contactName,
      email: partner.contactEmail,
      fallbackName: partner.name,
      existingContactCount: partner.existingContactCount,
    });
    if (plan) plans.push(plan);
  }
  return plans;
}

export type ParsedOrgPartnerContactInput = {
  name: string;
  email: string;
  role: OrgPartnerContactRole;
  isPrimary: boolean;
};

export function parseOrgPartnerContactInput(input: {
  name?: string | null;
  email?: string | null;
  role?: string | null;
  isPrimary?: boolean;
}):
  | { ok: true; value: ParsedOrgPartnerContactInput }
  | { ok: false; error: string } {
  const name = input.name?.trim() ?? "";
  if (!name) return { ok: false, error: "Contact name is required" };
  if (name.length > 200) {
    return { ok: false, error: "Contact name is too long" };
  }
  const email = normalizeContactEmail(input.email);
  if (!email) return { ok: false, error: "A valid contact email is required" };
  const roleRaw = (input.role ?? "OTHER").trim().toUpperCase();
  if (!isOrgPartnerContactRole(roleRaw)) {
    return { ok: false, error: "Invalid contact role" };
  }
  return {
    ok: true,
    value: {
      name,
      email,
      role: roleRaw,
      isPrimary: Boolean(input.isPrimary),
    },
  };
}
