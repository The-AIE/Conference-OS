/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import type { CrmSubjectKind, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  crmCollisionSnapshotFingerprint,
  crmCollisionSourceFingerprint,
  crmNameCollision,
  normalizeCrmEmail,
  partnerSelfLinkSubjectId,
  personDisplayName,
} from "@/lib/crm/local-core";
import {
  incomingSubjectKindWriteFields,
  resolveSubjectKindKey,
  subjectKindWriteFields,
  toLegacySubjectKind,
} from "@/lib/crm/registry";
import { enrichCrmContactSafe } from "@/lib/crm/enrichment";

const log = createLogger("crm-contact-spine");

export {
  crmCollisionSourceFingerprint,
  partnerSelfLinkSubjectId,
};

export const CRM_COLLISION_SOURCES = {
  backfill: "backfill",
  csvImport: "csv_import",
  registrationApi: "registration_api",
  registrationPublic: "registration_public",
  historicalAudit: "historical_audit",
} as const;

export type CrmCollisionSource =
  (typeof CRM_COLLISION_SOURCES)[keyof typeof CRM_COLLISION_SOURCES];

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

/**
 * #1598 review round 3 (Codex, High #2): lets a caller run this write
 * inside its own `prisma.$transaction`, so a claim + contact upsert + link
 * creation commit or roll back as one atomic unit instead of three
 * independent statements that can be interrupted between them.
 */
type DbClient = Prisma.TransactionClient | typeof prisma;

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
  /**
   * Accept-resolution path: same email is already reviewed as one person.
   * Skip the name-collision flag so the stored payload can be applied.
   */
  ignoreCollision?: boolean;
  /** Run inside this transaction/client instead of the top-level singleton. */
  db?: DbClient;
  /**
   * Skip the fire-and-forget enrichment call on creation. Enrichment does
   * external network I/O and must never run while holding a DB transaction
   * open — callers running inside a transaction pass true and trigger
   * enrichment themselves once the transaction has committed.
   */
  skipEnrichment?: boolean;
};

export type EnsureContactResult =
  | { status: "created" | "existing" | "updated"; contactId: string }
  | {
      status: "collision";
      contactId: string;
      reason: string;
      existingFirstName: string | null;
      existingLastName: string | null;
    }
  | { status: "invalid_email" };

function collisionResult(
  existing: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    companyName: string | null;
  },
  incoming: {
    firstName?: string | null;
    lastName?: string | null;
    companyName?: string | null;
    email: string;
  },
): Extract<EnsureContactResult, { status: "collision" }> {
  return {
    status: "collision",
    contactId: existing.id,
    existingFirstName: existing.firstName,
    existingLastName: existing.lastName,
    reason: `Collision: existing "${personDisplayName(existing)}" vs incoming "${personDisplayName(
      {
        firstName: incoming.firstName,
        lastName: incoming.lastName,
        companyName: incoming.companyName,
        email: incoming.email,
      },
    )}"`,
  };
}

/**
 * Find-or-create CrmContact by org+email. NEVER auto-merges on name collision.
 * Atomic upsert on (organizationId, email) — no find-then-create P2002 race.
 */
export async function ensureCrmContact(
  input: EnsureContactInput,
): Promise<EnsureContactResult> {
  const db = input.db ?? prisma;
  const email = normalizeCrmEmail(input.email);
  if (!email) return { status: "invalid_email" };

  const existing = await db.crmContact.findUnique({
    where: {
      organizationId_email: {
        organizationId: input.organizationId,
        email,
      },
    },
  });

  if (existing && !input.ignoreCollision) {
    if (
      crmNameCollision(existing, {
        firstName: input.firstName,
        lastName: input.lastName,
        companyName: input.companyName,
      })
    ) {
      return collisionResult(existing, { ...input, email });
    }
  }

  if (input.dryRun) {
    return existing
      ? { status: "existing", contactId: existing.id }
      : { status: "created", contactId: "dry-run" };
  }

  const tags = Array.from(
    new Set([...(existing?.tags ?? []), ...(input.tags ?? [])]),
  ).slice(0, 40);
  const roleHints = Array.from(
    new Set([...(existing?.roleHints ?? []), ...(input.roleHints ?? [])]),
  ).slice(0, 20);

  const update: Prisma.CrmContactUpdateInput = {};
  if (existing) {
    if (!existing.firstName && input.firstName) update.firstName = input.firstName;
    if (!existing.lastName && input.lastName) update.lastName = input.lastName;
    if (!existing.phone && input.phone) update.phone = input.phone;
    if (!existing.companyName && input.companyName) {
      update.companyName = input.companyName;
    }
    if (!existing.jobTitle && input.jobTitle) update.jobTitle = input.jobTitle;
    if (input.tags && input.tags.length > 0) {
      update.tags = { push: input.tags.slice(0, 40) };
    }
    if (input.roleHints && input.roleHints.length > 0) {
      update.roleHints = { push: input.roleHints.slice(0, 20) };
    }
    if (existing.isProspect && input.isProspect === false) {
      update.isProspect = false;
    }
  }

  const row = await db.crmContact.upsert({
    where: {
      organizationId_email: {
        organizationId: input.organizationId,
        email,
      },
    },
    create: {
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
    update,
  });

  if (!existing && !input.ignoreCollision) {
    if (
      crmNameCollision(row, {
        firstName: input.firstName,
        lastName: input.lastName,
        companyName: input.companyName,
      })
    ) {
      return collisionResult(row, { ...input, email });
    }
    // #1598 review round 3: never do external enrichment I/O while a
    // caller-owned transaction is open — they enrich themselves post-commit.
    if (!input.skipEnrichment) {
      await enrichCrmContactSafe(row.id);
    }
    return { status: "created", contactId: row.id };
  }

  const changed =
    Object.keys(update).length > 0 ||
    tags.length !== (existing?.tags.length ?? 0) ||
    roleHints.length !== (existing?.roleHints.length ?? 0);
  return {
    status: existing ? (changed ? "updated" : "existing") : "created",
    contactId: row.id,
  };
}

export type RecordCrmContactCollisionInput = {
  organizationId: string;
  contactId: string;
  source: string;
  sourceLabel?: string | null;
  sourceFingerprint: string;
  incomingEmail: string;
  incomingFirstName?: string | null;
  incomingLastName?: string | null;
  incomingPhone?: string | null;
  incomingCompanyName?: string | null;
  incomingJobTitle?: string | null;
  incomingTags?: string[];
  incomingRoleHints?: string[];
  incomingSubjectKind: CrmSubjectKind;
  incomingSubjectId: string;
  incomingEventId?: string | null;
  existingFirstName?: string | null;
  existingLastName?: string | null;
};

/**
 * Persist a collision immediately via upsert on sourceFingerprint.
 * Re-runs of the same source row refresh the snapshot but do not duplicate.
 */
export async function recordCrmContactCollision(
  input: RecordCrmContactCollisionInput,
): Promise<{ id: string; created: boolean }> {
  const existing = await prisma.crmContactCollision.findUnique({
    where: {
      organizationId_sourceFingerprint: {
        organizationId: input.organizationId,
        sourceFingerprint: input.sourceFingerprint,
      },
    },
    select: { id: true },
  });

  const row = await prisma.crmContactCollision.upsert({
    where: {
      organizationId_sourceFingerprint: {
        organizationId: input.organizationId,
        sourceFingerprint: input.sourceFingerprint,
      },
    },
    create: {
      organizationId: input.organizationId,
      contactId: input.contactId,
      source: input.source,
      sourceLabel: input.sourceLabel ?? null,
      sourceFingerprint: input.sourceFingerprint,
      incomingEmail: input.incomingEmail,
      incomingFirstName: input.incomingFirstName ?? null,
      incomingLastName: input.incomingLastName ?? null,
      incomingPhone: input.incomingPhone ?? null,
      incomingCompanyName: input.incomingCompanyName ?? null,
      incomingJobTitle: input.incomingJobTitle ?? null,
      incomingTags: input.incomingTags ?? [],
      incomingRoleHints: input.incomingRoleHints ?? [],
      ...incomingSubjectKindWriteFields(input.incomingSubjectKind),
      incomingSubjectId: input.incomingSubjectId,
      incomingEventId: input.incomingEventId ?? null,
      existingFirstName: input.existingFirstName ?? null,
      existingLastName: input.existingLastName ?? null,
    },
    update: {
      contactId: input.contactId,
      sourceLabel: input.sourceLabel ?? null,
      incomingEmail: input.incomingEmail,
      incomingFirstName: input.incomingFirstName ?? null,
      incomingLastName: input.incomingLastName ?? null,
      incomingPhone: input.incomingPhone ?? null,
      incomingCompanyName: input.incomingCompanyName ?? null,
      incomingJobTitle: input.incomingJobTitle ?? null,
      incomingTags: input.incomingTags ?? [],
      incomingRoleHints: input.incomingRoleHints ?? [],
      ...incomingSubjectKindWriteFields(input.incomingSubjectKind),
      incomingSubjectId: input.incomingSubjectId,
      incomingEventId: input.incomingEventId ?? null,
      existingFirstName: input.existingFirstName ?? null,
      existingLastName: input.existingLastName ?? null,
    },
    select: { id: true },
  });
  return { id: row.id, created: !existing };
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
  /** #1598 review round 3: run inside a caller-owned transaction. */
  db?: DbClient;
}): Promise<"created" | "existing"> {
  const db = input.db ?? prisma;
  if (
    input.subjectKind === "PARTNER" &&
    input.eventId &&
    input.subjectId === partnerSelfLinkSubjectId(input.contactId, input.eventId)
  ) {
    const legacy = await db.crmContactLink.findFirst({
      where: {
        contactId: input.contactId,
        subjectKind: "PARTNER",
        subjectId: input.contactId,
        eventId: input.eventId,
      },
      select: { id: true },
    });
    if (legacy) {
      if (input.dryRun) return "existing";
      await db.crmContactLink.update({
        where: { id: legacy.id },
        data: { subjectId: input.subjectId },
      });
      return "existing";
    }
  }

  const existing = await db.crmContactLink.findUnique({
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
  await db.crmContactLink.upsert({
    where: {
      contactId_subjectKind_subjectId: {
        contactId: input.contactId,
        subjectKind: input.subjectKind,
        subjectId: input.subjectId,
      },
    },
    create: {
      contactId: input.contactId,
      eventId: input.eventId ?? null,
      ...subjectKindWriteFields(input.subjectKind),
      subjectId: input.subjectId,
    },
    update: {},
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
  jobTitle?: string | null;
  source?: string;
  collisionSource?: CrmCollisionSource;
  /** Skip crmNameCollision (group-order suppression). */
  suppressCollision?: boolean;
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
    jobTitle: input.jobTitle,
    source: input.source ?? "transaction",
    // Becoming a real subject clears pure-prospect isolation for consent flows.
    isProspect: false,
    ignoreCollision: input.suppressCollision === true,
  });

  if (ensured.status === "invalid_email") {
    return { contactId: null, status: "invalid_email" };
  }

  if (ensured.status === "collision") {
    const collisionSource =
      input.collisionSource ?? CRM_COLLISION_SOURCES.registrationApi;
    const email = normalizeCrmEmail(input.email) ?? "";
    await recordCrmContactCollision({
      organizationId,
      contactId: ensured.contactId,
      source: collisionSource,
      sourceLabel: input.subjectId,
      sourceFingerprint: crmCollisionSourceFingerprint({
        source: collisionSource,
        subjectKind: input.subjectKind,
        subjectId: input.subjectId,
      }),
      incomingEmail: email,
      incomingFirstName: input.firstName,
      incomingLastName: input.lastName,
      incomingPhone: input.phone,
      incomingCompanyName: input.companyName,
      incomingJobTitle: input.jobTitle,
      incomingSubjectKind: input.subjectKind,
      incomingSubjectId: input.subjectId,
      incomingEventId: input.eventId,
      existingFirstName: ensured.existingFirstName,
      existingLastName: ensured.existingLastName,
    });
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
 * Best-effort public-registration hook. Never throws; never called inside
 * the inventory/payment transaction.
 */
export async function linkPublicRegistrationToCrmSafe(input: {
  email: string | null | undefined;
  eventId: string;
  registrationId: string;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  phone?: string | null;
}): Promise<void> {
  try {
    await linkSubjectToContactByEmail({
      email: input.email,
      eventId: input.eventId,
      subjectKind: "REGISTRATION",
      subjectId: input.registrationId,
      firstName: input.firstName,
      lastName: input.lastName,
      companyName: input.companyName,
      phone: input.phone,
      source: "registration",
      collisionSource: CRM_COLLISION_SOURCES.registrationPublic,
    });
  } catch (error) {
    log.error("public registration CRM link failed:", error);
  }
}

/**
 * Group-order suppression: one contact per purchaser email, every seat in
 * the order links to it, no per-row collision flags.
 */
export async function linkGroupOrderRegistrationsToCrmSafe(input: {
  eventId: string;
  purchaserEmail: string;
  purchaserFirstName: string;
  purchaserLastName: string;
  purchaserPhone?: string | null;
  registrationIds: string[];
}): Promise<void> {
  try {
    const organizationId = await getSiteOrganizationId();
    if (!organizationId || input.registrationIds.length === 0) return;

    const ensured = await ensureCrmContact({
      organizationId,
      email: input.purchaserEmail,
      firstName: input.purchaserFirstName,
      lastName: input.purchaserLastName,
      phone: input.purchaserPhone,
      source: "registration",
      isProspect: false,
      ignoreCollision: true,
    });
    if (ensured.status === "invalid_email") return;

    for (const registrationId of input.registrationIds) {
      await ensureCrmContactLink({
        contactId: ensured.contactId,
        eventId: input.eventId,
        subjectKind: "REGISTRATION",
        subjectId: registrationId,
      });
    }
  } catch (error) {
    log.error("group-order CRM link failed:", error);
  }
}

/** Statuses from which any of accept/reject/skip may still transition. */
const CRM_COLLISION_RESOLVABLE_STATUSES = ["open", "skipped"] as const;

type CollisionSnapshotRow = {
  id: string;
  incomingEmail: string;
  incomingFirstName: string | null;
  incomingLastName: string | null;
  incomingCompanyName: string | null;
  incomingJobTitle: string | null;
  /** #1598 review round 4 (Codex, High): must be in the claim predicate —
   * accept reads this field AFTER the claim to build the CrmContact upsert. */
  incomingPhone: string | null;
  /** #1598 self-audit ahead of review round 5: not part of sourceFingerprint,
   * and recordCrmContactCollision's upsert can update it on a re-run — same
   * gap class as incomingPhone. Accept reads it after the claim for the
   * link's eventId and PARTNER subjectId derivation. */
  incomingEventId: string | null;
  incomingTags: string[];
  incomingRoleHints: string[];
  existingFirstName: string | null;
  existingLastName: string | null;
  source: string;
  sourceLabel: string | null;
};

/**
 * #1598 review round 3 (Codex, High #1): the atomic claim below proves
 * nothing changed between the SERVER's read and its write — it says
 * nothing about whether what the server just read is what a HUMAN actually
 * reviewed a moment earlier in the browser. `expectedSnapshotFingerprint`
 * is therefore REQUIRED, not optional: every caller must state what it
 * believes it is deciding about, and this function fails closed (rather
 * than silently proceeding) when that no longer matches a fresh read.
 * Together with `resolvableClaimWhere`'s unconditional field-level
 * compare-and-set, this closes both intervals — client-to-server AND
 * server-read-to-server-write.
 */
function checkSnapshotFreshness(
  row: CollisionSnapshotRow,
  expectedSnapshotFingerprint: string,
): { ok: true } | { ok: false; error: string } {
  if (!expectedSnapshotFingerprint || !expectedSnapshotFingerprint.trim()) {
    return {
      ok: false,
      error: "Missing snapshot fingerprint — refresh and try again.",
    };
  }
  if (crmCollisionSnapshotFingerprint(row) !== expectedSnapshotFingerprint) {
    return {
      ok: false,
      error:
        "This collision's details changed since you loaded it — refresh and try again.",
    };
  }
  return { ok: true };
}

/**
 * #1598 review round 2 (Codex, High #1 + #2 + #3): the actual concurrency
 * guard. Every reviewable field the modal displays becomes part of the
 * WHERE clause of the SAME atomic UPDATE that performs the status
 * transition — not a separate pre-check. This closes all three round-2
 * findings at once:
 *   - runs BEFORE any CrmContact/CrmContactLink side effect (claim-first),
 *     so a lost race never creates a link for a collision that ends up
 *     "rejected" (High #1);
 *   - the freshness comparison IS the write's own predicate, evaluated by
 *     Postgres atomically against the row's live state, not a value read
 *     moments earlier by the app (High #2);
 *   - it is unconditional — it does not depend on the caller having passed
 *     `expectedSnapshotFingerprint` at all, so there is no "fails open"
 *     path for a caller that omits it (High #3).
 * A row whose relevant fields changed in ANY way since `row` was read — by
 * another admin's decision OR by a re-run backfill/import refreshing the
 * incoming payload — simply does not match this WHERE clause, and the
 * claim reports 0 affected rows instead of resolving stale content.
 */
function resolvableClaimWhere(row: CollisionSnapshotRow): Prisma.CrmContactCollisionWhereInput {
  return {
    id: row.id,
    status: { in: [...CRM_COLLISION_RESOLVABLE_STATUSES] },
    incomingEmail: row.incomingEmail,
    incomingFirstName: row.incomingFirstName,
    incomingLastName: row.incomingLastName,
    incomingCompanyName: row.incomingCompanyName,
    incomingJobTitle: row.incomingJobTitle,
    incomingPhone: row.incomingPhone,
    incomingEventId: row.incomingEventId,
    incomingTags: { equals: row.incomingTags },
    incomingRoleHints: { equals: row.incomingRoleHints },
    existingFirstName: row.existingFirstName,
    existingLastName: row.existingLastName,
    source: row.source,
    sourceLabel: row.sourceLabel,
  };
}

const CRM_COLLISION_RACE_ERROR =
  "Collision was resolved or changed by someone else just now — refresh and try again.";

/** Thrown inside `$transaction` to trigger a rollback with a specific,
 * caller-facing error rather than falling through to a generic 500. */
class CrmCollisionAbort extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrmCollisionAbort";
  }
}

export async function acceptCrmContactCollision(input: {
  collisionId: string;
  resolvedByUserId: string;
  /** #1598 review round 3: required — see checkSnapshotFreshness. */
  expectedSnapshotFingerprint: string;
}): Promise<
  | { ok: true; contactId: string; linkStatus: "created" | "existing" }
  | { ok: false; error: string }
> {
  const row = await prisma.crmContactCollision.findUnique({
    where: { id: input.collisionId },
  });
  if (!row) return { ok: false, error: "Collision not found" };
  // #1598: "skipped" is a deferral, not a decision — accept must still be
  // reachable afterward. Only accepted/rejected are terminal.
  if (!(CRM_COLLISION_RESOLVABLE_STATUSES as readonly string[]).includes(row.status)) {
    return { ok: false, error: `Collision is already ${row.status}` };
  }
  const freshness = checkSnapshotFreshness(row, input.expectedSnapshotFingerprint);
  if (!freshness.ok) return freshness;

  const incomingKey = resolveSubjectKindKey({
    subjectKindKey: row.incomingSubjectKindKey,
    subjectKind: row.incomingSubjectKind,
  });
  const incomingKind = incomingKey
    ? toLegacySubjectKind(incomingKey)
    : row.incomingSubjectKind;

  try {
    // #1598 review round 3 (Codex, High #2): claim + contact upsert + link
    // creation are now ONE database transaction. If anything after the
    // claim throws — invalid email, a dropped connection, the process
    // dying — Postgres rolls back the claim along with it, so a collision
    // can never end up "accepted" with no completed link.
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.crmContactCollision.updateMany({
        where: resolvableClaimWhere(row),
        data: {
          status: "accepted",
          resolvedByUserId: input.resolvedByUserId,
          resolvedAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new CrmCollisionAbort(CRM_COLLISION_RACE_ERROR);
      }

      const ensured = await ensureCrmContact({
        organizationId: row.organizationId,
        email: row.incomingEmail,
        firstName: row.incomingFirstName,
        lastName: row.incomingLastName,
        phone: row.incomingPhone,
        companyName: row.incomingCompanyName,
        jobTitle: row.incomingJobTitle,
        tags: row.incomingTags,
        roleHints: row.incomingRoleHints,
        source: "collision_accept",
        isProspect: incomingKind === "PARTNER",
        ignoreCollision: true,
        db: tx,
        skipEnrichment: true,
      });
      if (ensured.status === "invalid_email") {
        throw new CrmCollisionAbort("Stored collision email is invalid");
      }

      const subjectId =
        incomingKind === "PARTNER" && row.incomingEventId
          ? partnerSelfLinkSubjectId(ensured.contactId, row.incomingEventId)
          : row.incomingSubjectId;

      const linkStatus = await ensureCrmContactLink({
        contactId: ensured.contactId,
        eventId: row.incomingEventId,
        subjectKind: incomingKind,
        subjectId,
        db: tx,
      });

      return {
        contactId: ensured.contactId,
        linkStatus,
        isNewContact: ensured.status === "created",
      };
    });

    // Enrichment does external I/O — only run it once the transaction
    // (and therefore the contact row) has actually committed.
    if (result.isNewContact) {
      await enrichCrmContactSafe(result.contactId);
    }
    return { ok: true, contactId: result.contactId, linkStatus: result.linkStatus };
  } catch (error) {
    if (error instanceof CrmCollisionAbort) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export async function rejectCrmContactCollision(input: {
  collisionId: string;
  resolvedByUserId: string;
  expectedSnapshotFingerprint: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await prisma.crmContactCollision.findUnique({
    where: { id: input.collisionId },
  });
  if (!row) return { ok: false, error: "Collision not found" };
  // #1598: "skipped" is a deferral, not a decision — reject must still be
  // reachable afterward. Only accepted/rejected are terminal.
  if (!(CRM_COLLISION_RESOLVABLE_STATUSES as readonly string[]).includes(row.status)) {
    return { ok: false, error: `Collision is already ${row.status}` };
  }
  const freshness = checkSnapshotFreshness(row, input.expectedSnapshotFingerprint);
  if (!freshness.ok) return freshness;

  const claimed = await prisma.crmContactCollision.updateMany({
    where: resolvableClaimWhere(row),
    data: {
      status: "rejected",
      resolvedByUserId: input.resolvedByUserId,
      resolvedAt: new Date(),
    },
  });
  if (claimed.count === 0) {
    return { ok: false, error: CRM_COLLISION_RACE_ERROR };
  }
  return { ok: true };
}

/**
 * #1598 Explicit third choice on the collision review modal: "skip for now".
 * Never merges, never rejects — just stamps who deferred the decision and
 * when, so the incoming row keeps flagging for review (idempotent re-runs of
 * the same source keep refreshing the snapshot via recordCrmContactCollision)
 * without a silent, unrecorded no-op standing in for a real decision.
 *
 * #1598 review round 2 (Codex, High #1/#2/#3): skip must never overwrite a
 * row whose status OR content moved since it was read — `resolvableClaimWhere`
 * enforces both, atomically, unconditionally.
 */
export async function skipCrmContactCollision(input: {
  collisionId: string;
  resolvedByUserId: string;
  expectedSnapshotFingerprint: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = await prisma.crmContactCollision.findUnique({
    where: { id: input.collisionId },
  });
  if (!row) return { ok: false, error: "Collision not found" };
  if (!(CRM_COLLISION_RESOLVABLE_STATUSES as readonly string[]).includes(row.status)) {
    return { ok: false, error: `Collision is already ${row.status}` };
  }
  const freshness = checkSnapshotFreshness(row, input.expectedSnapshotFingerprint);
  if (!freshness.ok) return freshness;

  const claimed = await prisma.crmContactCollision.updateMany({
    where: resolvableClaimWhere(row),
    data: {
      status: "skipped",
      resolvedByUserId: input.resolvedByUserId,
      resolvedAt: new Date(),
    },
  });
  if (claimed.count === 0) {
    return { ok: false, error: CRM_COLLISION_RACE_ERROR };
  }
  return { ok: true };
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
