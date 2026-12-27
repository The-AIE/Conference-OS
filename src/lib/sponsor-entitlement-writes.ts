/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Organizer writes for #874 entitlement storage (#877).
 *
 * Reads and writes stay inside one event. A missing policy is created with
 * both category switches off, so saving a source does not activate tickets
 * or attendee reports. This module does not resolve entitlements or issue
 * passes. Callers authorize first, and writes recheck that grant.
 */
import { createHash } from "node:crypto";
import { appError } from "@/lib/errors";
import { validateSafeFreeText } from "@/lib/input-security";

export type EntitlementSourceKind = "tier" | "addOn" | "exception";

export type EntitlementAllowanceInput = { ticketTypeId: string; quantity: number };

export type SaveEntitlementSourceInput = {
  eventId: string;
  actorId: string;
  kind: EntitlementSourceKind;
  targetId: string;
  /** Fingerprint of the source the organizer reviewed. Null only when no source existed. */
  expectedSourceState: string | null;
  allowances: EntitlementAllowanceInput[];
  attendeeReportAllowed: boolean | null;
  approvalReason?: string | null;
};

export type SaveEntitlementPolicyInput = {
  eventId: string;
  actorId: string;
  ticketsConfigured: boolean;
  reportsConfigured: boolean;
};

export type RetireEntitlementSourceInput = {
  eventId: string;
  actorId: string;
  kind: EntitlementSourceKind;
  targetId: string;
  sourceId: string;
  expectedSourceState: string;
  reason: string;
};

export type EntitlementAuthorizer = () => Promise<string | null | undefined>;

type PolicyRow = { eventId: string; ticketsConfigured: boolean; reportsConfigured: boolean };
type SourceRow = {
  id: string;
  eventId: string;
  tierId: string | null;
  addOnId: string | null;
  eventSponsorId: string | null;
  attendeeReportAllowed: boolean | null;
  approvedByUserId: string | null;
  approvedAt: Date | null;
  approvalReason: string | null;
  allowances: { ticketTypeId: string; quantity: number }[];
};

export type SponsorEntitlementWriteDb = {
  $transaction<T>(fn: (tx: SponsorEntitlementWriteDb) => Promise<T>): Promise<T>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  event: { findUnique(args: { where: { id: string }; select: { id: true } }): Promise<{ id: string } | null> };
  sponsorEntitlementPolicy: {
    findUnique(args: { where: { eventId: string } }): Promise<PolicyRow | null>;
    upsert(args: {
      where: { eventId: string };
      create: PolicyRow;
      update: Partial<Pick<PolicyRow, "ticketsConfigured" | "reportsConfigured">>;
    }): Promise<PolicyRow>;
    updateMany(args: {
      where: { eventId: string; ticketsConfigured: false; reportsConfigured: false };
      data: { ticketsConfigured: false; reportsConfigured: false };
    }): Promise<{ count: number }>;
  };
  sponsorEntitlementSource: {
    findMany(args: { where: { eventId: string }; include: { allowances: true } }): Promise<SourceRow[]>;
    findFirst(args: {
      where: { eventId: string; tierId?: string; addOnId?: string; eventSponsorId?: string };
      include: { allowances: true };
    }): Promise<SourceRow | null>;
    create(args: { data: Omit<SourceRow, "id" | "allowances"> }): Promise<SourceRow>;
    update(args: {
      where: { id: string };
      data: Partial<Pick<SourceRow, "attendeeReportAllowed" | "approvedByUserId" | "approvedAt" | "approvalReason">>;
    }): Promise<SourceRow>;
    delete(args: { where: { id: string } }): Promise<unknown>;
  };
  sponsorTicketAllowance: {
    deleteMany(args: { where: { sourceId: string; eventId: string } }): Promise<unknown>;
    createMany(args: { data: { sourceId: string; eventId: string; ticketTypeId: string; quantity: number }[] }): Promise<unknown>;
  };
  ticketType: { findMany(args: { where: { eventId: string }; select: { id: true; name: true } }): Promise<{ id: string; name: string }[]> };
  sponsorTier: { findMany(args: { where: { eventId: string }; select: { id: true; name: true } }): Promise<{ id: string; name: string }[]> };
  sponsorAddOn: { findMany(args: { where: { eventId: string }; select: { id: true; name: true } }): Promise<{ id: string; name: string }[]> };
  eventSponsor: {
    findMany(args: {
      where: { eventId: string };
      select: { id: true; sponsor: { select: { companyName: true } } };
    }): Promise<{ id: string; sponsor: { companyName: string } }[]>;
    findFirst(args: { where: { id: string; eventId: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
  auditLog: { create(args: { data: {
    actorType: "HUMAN"; actorId: string; action: string; entityType: string; entityId: string; diff: object;
  } }): Promise<unknown> };
};

function fail(message: string): never {
  throw appError("ERR_API_001", { message });
}

function kindOf(source: Pick<SourceRow, "tierId" | "addOnId" | "eventSponsorId">): EntitlementSourceKind {
  if (source.tierId) return "tier";
  if (source.addOnId) return "addOn";
  return "exception";
}

function targetIdOf(source: Pick<SourceRow, "tierId" | "addOnId" | "eventSponsorId">): string {
  return source.tierId ?? source.addOnId ?? source.eventSponsorId ?? "";
}

function snapshot(source: SourceRow | null) {
  if (!source) return null;
  return {
    id: source.id,
    kind: kindOf(source),
    targetId: targetIdOf(source),
    attendeeReportAllowed: source.attendeeReportAllowed,
    approvedByUserId: source.approvedByUserId,
    approvedAt: source.approvedAt,
    approvalReason: source.approvalReason,
    allowances: source.allowances.map(a => ({ ticketTypeId: a.ticketTypeId, quantity: a.quantity })),
  };
}

const SOURCE_STATE_RE = /^[a-f0-9]{64}$/;

/**
 * Equality of the reviewed source, not a monotonic revision. Includes identity,
 * allowances (zero is distinct from omitted), report choice, and approval
 * attribution so an in-place edit cannot be overwritten or retired from a stale editor.
 */
function sourceState(source: SourceRow | null): string | null {
  if (!source) return null;
  const allowances = source.allowances
    .map(a => [a.ticketTypeId, a.quantity] as const)
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return createHash("sha256").update(JSON.stringify([
    source.id, source.eventId, kindOf(source), targetIdOf(source),
    source.attendeeReportAllowed, source.approvedByUserId,
    source.approvedAt?.toISOString() ?? null,
    source.approvalReason, allowances,
  ])).digest("hex");
}

function requireSourceState(source: SourceRow | null, expected: string | null, allowAbsent: boolean) {
  if (expected === null) {
    if (!allowAbsent) fail("Entitlement source changed; reload and try again");
  } else if (typeof expected !== "string" || !SOURCE_STATE_RE.test(expected)) {
    fail("Entitlement source changed; reload and try again");
  }
  if (sourceState(source) !== expected) fail("Entitlement source changed; reload and try again");
}

async function requireEvent(db: SponsorEntitlementWriteDb, eventId: string) {
  const event = await db.event.findUnique({ where: { id: eventId }, select: { id: true } });
  if (!event) fail("Event not found");
}

async function recheckGrant(authorize: EntitlementAuthorizer, actorId: string) {
  const current = await authorize();
  if (!current || current !== actorId) fail("Authorization changed before the entitlement write");
}

function sponsorshipLabel(id: string, companyName: string) {
  return companyName.trim() ? `${companyName} (${id})` : id;
}

function isUniqueConflict(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

/** Retry once after a concurrent first insert. PostgreSQL aborts the losing transaction on P2002. */
async function runEntitlementWrite<T>(
  db: SponsorEntitlementWriteDb,
  fn: (tx: SponsorEntitlementWriteDb) => Promise<T>,
) {
  try {
    return await db.$transaction(fn);
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    return db.$transaction(fn);
  }
}

/** Create an inactive policy if needed, then refuse the write unless both switches are still off. */
async function holdInactivePolicy(db: SponsorEntitlementWriteDb, eventId: string) {
  await db.sponsorEntitlementPolicy.upsert({
    where: { eventId },
    create: { eventId, ticketsConfigured: false, reportsConfigured: false },
    update: {},
  });
  const held = await db.sponsorEntitlementPolicy.updateMany({
    where: { eventId, ticketsConfigured: false, reportsConfigured: false },
    data: { ticketsConfigured: false, reportsConfigured: false },
  });
  const policy = await db.sponsorEntitlementPolicy.findUnique({ where: { eventId } });
  if (!policy || held.count !== 1 || policy.ticketsConfigured || policy.reportsConfigured) {
    fail("Entitlement writes are staging-only until activation is available");
  }
  return policy;
}

async function lockSourceRow(db: SponsorEntitlementWriteDb, sourceId: string) {
  await db.$queryRaw`SELECT id FROM "SponsorEntitlementSource" WHERE id = ${sourceId} FOR UPDATE`;
}

async function readLockedSource(
  db: SponsorEntitlementWriteDb,
  where: { eventId: string; tierId?: string; addOnId?: string; eventSponsorId?: string },
) {
  const current = await db.sponsorEntitlementSource.findFirst({ where, include: { allowances: true } });
  if (current) {
    await lockSourceRow(db, current.id);
    return db.sponsorEntitlementSource.findFirst({ where, include: { allowances: true } });
  }
  return null;
}

async function requireTarget(db: SponsorEntitlementWriteDb, eventId: string, kind: EntitlementSourceKind, targetId: string) {
  if (kind === "tier") {
    const tiers = await db.sponsorTier.findMany({ where: { eventId }, select: { id: true, name: true } });
    if (!tiers.some(t => t.id === targetId)) fail("Tier is not in this event");
    return;
  }
  if (kind === "addOn") {
    const addOns = await db.sponsorAddOn.findMany({ where: { eventId }, select: { id: true, name: true } });
    if (!addOns.some(a => a.id === targetId)) fail("Add-on is not in this event");
    return;
  }
  const sponsorship = await db.eventSponsor.findFirst({ where: { id: targetId, eventId }, select: { id: true } });
  if (!sponsorship) fail("Sponsorship is not in this event");
}

function parseAllowances(allowances: EntitlementAllowanceInput[], ticketIds: Set<string>) {
  const seen = new Set<string>();
  return allowances.map(row => {
    if (!ticketIds.has(row.ticketTypeId)) fail("Ticket type is not in this event");
    if (!Number.isInteger(row.quantity) || row.quantity < 0) fail("Quantity must be a nonnegative integer");
    if (seen.has(row.ticketTypeId)) fail("Each ticket type may appear once");
    seen.add(row.ticketTypeId);
    return { ticketTypeId: row.ticketTypeId, quantity: row.quantity };
  });
}

function parseReason(kind: EntitlementSourceKind, reason: string | null | undefined) {
  if (kind !== "exception") {
    if (reason != null && reason.trim() !== "") fail("Only an exception stores an approval reason");
    return null;
  }
  const parsed = validateSafeFreeText(reason ?? "", { maxLength: 500, label: "Approval reason" });
  if (!parsed.ok) fail(parsed.error);
  return parsed.value;
}

export async function loadSponsorEntitlementEditor(db: SponsorEntitlementWriteDb, eventId: string) {
  await requireEvent(db, eventId);
  const [policy, ticketTypes, tiers, addOns, sponsorships, sources] = await Promise.all([
    db.sponsorEntitlementPolicy.findUnique({ where: { eventId } }),
    db.ticketType.findMany({ where: { eventId }, select: { id: true, name: true } }),
    db.sponsorTier.findMany({ where: { eventId }, select: { id: true, name: true } }),
    db.sponsorAddOn.findMany({ where: { eventId }, select: { id: true, name: true } }),
    db.eventSponsor.findMany({
      where: { eventId },
      select: { id: true, sponsor: { select: { companyName: true } } },
    }),
    db.sponsorEntitlementSource.findMany({ where: { eventId }, include: { allowances: true } }),
  ]);
  const names = new Map<string, string>([
    ...tiers.map(t => [t.id, t.name] as const),
    ...addOns.map(a => [a.id, a.name] as const),
    ...sponsorships.map(s => [s.id, sponsorshipLabel(s.id, s.sponsor.companyName)] as const),
  ]);
  return {
    policy: policy
      ? { ticketsConfigured: policy.ticketsConfigured, reportsConfigured: policy.reportsConfigured }
      : { ticketsConfigured: false, reportsConfigured: false },
    policyExists: policy !== null,
    ticketTypes,
    tiers,
    addOns,
    sponsorships: sponsorships.map(s => ({ id: s.id, name: sponsorshipLabel(s.id, s.sponsor.companyName) })),
    sources: sources.map(source => ({
      ...snapshot(source)!,
      sourceState: sourceState(source)!,
      targetName: names.get(targetIdOf(source)) ?? targetIdOf(source),
    })),
  };
}

export async function saveSponsorEntitlementPolicy(
  db: SponsorEntitlementWriteDb,
  input: SaveEntitlementPolicyInput,
  authorize: EntitlementAuthorizer,
) {
  return runEntitlementWrite(db, async tx => {
    await recheckGrant(authorize, input.actorId);
    await requireEvent(tx, input.eventId);
    if (input.ticketsConfigured || input.reportsConfigured) {
      fail("Entitlement activation is not available on this screen yet");
    }
    const existed = await tx.sponsorEntitlementPolicy.findUnique({ where: { eventId: input.eventId } });
    const saved = await holdInactivePolicy(tx, input.eventId);
    await recheckGrant(authorize, input.actorId);
    await tx.auditLog.create({
      data: {
        actorType: "HUMAN", actorId: input.actorId, action: "sponsor_entitlement.policy_saved",
        entityType: "SponsorEntitlementPolicy", entityId: input.eventId,
        diff: {
          before: existed
            ? { ticketsConfigured: existed.ticketsConfigured, reportsConfigured: existed.reportsConfigured }
            : null,
          after: { ticketsConfigured: saved.ticketsConfigured, reportsConfigured: saved.reportsConfigured },
        },
      },
    });
    return saved;
  });
}

export async function saveSponsorEntitlementSource(
  db: SponsorEntitlementWriteDb,
  input: SaveEntitlementSourceInput,
  authorize: EntitlementAuthorizer,
) {
  return runEntitlementWrite(db, async tx => {
    await recheckGrant(authorize, input.actorId);
    await requireEvent(tx, input.eventId);
    await requireTarget(tx, input.eventId, input.kind, input.targetId);
    const tickets = await tx.ticketType.findMany({ where: { eventId: input.eventId }, select: { id: true, name: true } });
    const allowances = parseAllowances(input.allowances, new Set(tickets.map(t => t.id)));
    const reason = parseReason(input.kind, input.approvalReason);
    await holdInactivePolicy(tx, input.eventId);
    const where = input.kind === "tier" ? { eventId: input.eventId, tierId: input.targetId }
      : input.kind === "addOn" ? { eventId: input.eventId, addOnId: input.targetId }
      : { eventId: input.eventId, eventSponsorId: input.targetId };
    const before = await readLockedSource(tx, where);
    requireSourceState(before, input.expectedSourceState, true);
    const approval = input.kind === "exception"
      ? { approvedByUserId: input.actorId, approvedAt: new Date(), approvalReason: reason }
      : { approvedByUserId: null, approvedAt: null, approvalReason: null };
    const source = before
      ? await tx.sponsorEntitlementSource.update({
        where: { id: before.id },
        data: { attendeeReportAllowed: input.attendeeReportAllowed, ...approval },
      })
      : await tx.sponsorEntitlementSource.create({
        data: {
          eventId: input.eventId,
          tierId: input.kind === "tier" ? input.targetId : null,
          addOnId: input.kind === "addOn" ? input.targetId : null,
          eventSponsorId: input.kind === "exception" ? input.targetId : null,
          attendeeReportAllowed: input.attendeeReportAllowed,
          ...approval,
        },
      });
    await tx.sponsorTicketAllowance.deleteMany({ where: { sourceId: source.id, eventId: input.eventId } });
    if (allowances.length) {
      await tx.sponsorTicketAllowance.createMany({
        data: allowances.map(row => ({ sourceId: source.id, eventId: input.eventId, ...row })),
      });
    }
    const after = await tx.sponsorEntitlementSource.findFirst({
      where: { eventId: input.eventId, ...(input.kind === "tier" ? { tierId: input.targetId }
        : input.kind === "addOn" ? { addOnId: input.targetId } : { eventSponsorId: input.targetId }) },
      include: { allowances: true },
    });
    await recheckGrant(authorize, input.actorId);
    await tx.auditLog.create({
      data: {
        actorType: "HUMAN", actorId: input.actorId, action: "sponsor_entitlement.source_saved",
        entityType: "SponsorEntitlementSource", entityId: source.id,
        diff: { before: snapshot(before), after: snapshot(after) },
      },
    });
    return after;
  });
}

export async function retireSponsorEntitlementSource(
  db: SponsorEntitlementWriteDb,
  input: RetireEntitlementSourceInput,
  authorize: EntitlementAuthorizer,
) {
  return runEntitlementWrite(db, async tx => {
    await recheckGrant(authorize, input.actorId);
    await requireEvent(tx, input.eventId);
    await requireTarget(tx, input.eventId, input.kind, input.targetId);
    const parsed = validateSafeFreeText(input.reason, { maxLength: 500, label: "Retirement reason" });
    if (!parsed.ok) fail(parsed.error);
    await holdInactivePolicy(tx, input.eventId);
    const where = input.kind === "tier" ? { eventId: input.eventId, tierId: input.targetId }
      : input.kind === "addOn" ? { eventId: input.eventId, addOnId: input.targetId }
      : { eventId: input.eventId, eventSponsorId: input.targetId };
    const before = await readLockedSource(tx, where);
    if (!before) fail("Entitlement source not found");
    if (before.id !== input.sourceId) fail("Entitlement source changed; reload and try again");
    requireSourceState(before, input.expectedSourceState, false);
    await recheckGrant(authorize, input.actorId);
    await tx.sponsorEntitlementSource.delete({ where: { id: before.id } });
    await tx.auditLog.create({
      data: {
        actorType: "HUMAN", actorId: input.actorId, action: "sponsor_entitlement.source_retired",
        entityType: "SponsorEntitlementSource", entityId: before.id,
        diff: { before: snapshot(before), after: null, reason: parsed.value },
      },
    });
    return snapshot(before);
  });
}
