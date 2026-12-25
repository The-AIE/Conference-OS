/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * One resolver for sponsor ticket and attendee-report entitlements (#877).
 *
 * It reads the #874 storage and combines a sponsorship's tier, its add-on
 * purchases and its approved exception into one answer. It assigns nothing,
 * writes nothing and knows no package. Names, prices and roles never grant.
 *
 * Precedence, per event and per sponsorship:
 *
 * 1. A category that is not configured for the event resolves to
 *    `configured: false`. Callers keep their prior behavior for it.
 * 2. Applicable sources are the source for the sponsorship's own tier, the
 *    source for each add-on this exact sponsorship holds a purchase of, and
 *    the approved exception for this exact sponsorship. Each source counts
 *    once however many times it or its purchase is supplied. Copies of one
 *    source ID that disagree throw.
 * 3. Tickets, per ticket type: an exception row replaces the package total
 *    for that ticket type only. Without one, the limit is the tier quantity
 *    plus each purchased add-on quantity. A ticket type no applicable source
 *    names has no allowance. A stored zero is an explicit limit of zero.
 * 4. Attendee report: a decision on the exception wins. Without one, any
 *    explicit denial from the tier or a purchased add-on denies, otherwise
 *    any explicit allowance allows, otherwise there is no decision. Only
 *    `allowed` permits anything, and #880 still requires its own checks.
 *
 * Rows from another event are never applied. Every supplied row in this event
 * is checked against the #874 storage invariants and a broken one throws, so a
 * caller can only fail closed. That check does not depend on whether a source
 * applies to this sponsorship or whether the category is configured.
 */

export type SponsorTicketClass = "CONFERENCE" | "TRAINING";
export type SponsorEntitlementSourceKind = "tier" | "addOn" | "exception";

export type SponsorEntitlementInput = {
  sponsorship: { id: string; eventId: string; tierId: string };
  /** Null when the event has never been configured. */
  policy: { eventId: string; ticketsConfigured: boolean; reportsConfigured: boolean } | null;
  ticketRules: {
    ticketTypeId: string;
    eventId: string;
    classification: SponsorTicketClass | null;
    restricted: boolean;
    requiredTrainingQuestionId: string | null;
  }[];
  sources: {
    id: string;
    eventId: string;
    tierId: string | null;
    addOnId: string | null;
    eventSponsorId: string | null;
    attendeeReportAllowed: boolean | null;
    approvedByUserId: string | null;
    approvedAt: Date | null;
    approvalReason: string | null;
    allowances: { ticketTypeId: string; eventId: string; quantity: number }[];
  }[];
  purchases: { eventSponsorId: string; addOnId: string; addOn: { eventId: string } }[];
};

export type SponsorTicketContribution = {
  sourceId: string;
  kind: SponsorEntitlementSourceKind;
  quantity: number;
  /** False when an exception row replaced this package quantity. */
  applied: boolean;
};

export type SponsorTicketEntitlement = {
  ticketTypeId: string;
  /** Null means the organizer has not classified this ticket type. */
  classification: SponsorTicketClass | null;
  restricted: boolean;
  requiredTrainingQuestionId: string | null;
  limit: number;
  basis: "package" | "exception";
  contributions: SponsorTicketContribution[];
};

export type SponsorReportDecision = "allowed" | "denied" | "none";

export type ResolvedSponsorEntitlements = {
  eventId: string;
  eventSponsorId: string;
  tickets:
    | { configured: false }
    | {
        configured: true;
        /** Sorted by ticket type ID. Absent ticket types have no allowance. */
        byTicketType: SponsorTicketEntitlement[];
        /** Classes never pool. Unclassified ticket types stay separate. */
        totals: { conference: number; training: number; unclassified: number };
      };
  attendeeReport:
    | { configured: false }
    | {
        configured: true;
        decision: SponsorReportDecision;
        basis: "package" | "exception" | null;
        deciders: { sourceId: string; kind: SponsorEntitlementSourceKind; allowed: boolean }[];
      };
  /**
   * Supplied rows that were never applied because they belong elsewhere.
   * `foreignEventRows` counts each foreign policy, rule and source once, plus
   * each foreign allowance under a source in this event.
   */
  ignored: { foreignEventRows: number; foreignPurchases: number };
};

export class SponsorEntitlementDataError extends Error {
  constructor(readonly reason: string) {
    super(`Sponsor entitlement data is inconsistent: ${reason}`);
    this.name = "SponsorEntitlementDataError";
  }
}

type Source = SponsorEntitlementInput["sources"][number];

function kindOf(source: Source): SponsorEntitlementSourceKind {
  const targets = [source.tierId, source.addOnId, source.eventSponsorId].filter(id => id !== null);
  if (targets.length !== 1) throw new SponsorEntitlementDataError("source-target");
  if (source.tierId !== null) return "tier";
  if (source.addOnId !== null) return "addOn";
  if (!source.approvedByUserId?.trim() || !source.approvalReason?.trim() ||
      !(source.approvedAt instanceof Date) || Number.isNaN(source.approvedAt.getTime())) {
    throw new SponsorEntitlementDataError("exception-approval");
  }
  return "exception";
}

/** Everything a source asserts, in an order-independent form, for comparing copies of one ID. */
function sourceFingerprint(source: Source): string {
  const approvedAt = source.approvedAt instanceof Date ? source.approvedAt.getTime() : source.approvedAt;
  return JSON.stringify([
    source.tierId, source.addOnId, source.eventSponsorId, source.attendeeReportAllowed,
    source.approvedByUserId, Number.isNaN(approvedAt) ? "invalid" : approvedAt, source.approvalReason,
    source.allowances.map(a => [a.ticketTypeId, a.eventId, a.quantity])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  ]);
}

/**
 * The one place that decides whether a purchase row counts. It mirrors the
 * existing benefit code: a row for this exact sponsorship whose add-on is in
 * the sponsorship's event. Whether payment is also required is not decided here.
 */
export function qualifyingAddOnIds(input: Pick<SponsorEntitlementInput, "sponsorship" | "purchases">) {
  const { id, eventId } = input.sponsorship;
  return new Set(input.purchases
    .filter(p => p.eventSponsorId === id && p.addOn.eventId === eventId)
    .map(p => p.addOnId));
}

export function resolveSponsorEntitlements(input: SponsorEntitlementInput): ResolvedSponsorEntitlements {
  const { sponsorship, policy } = input;
  const eventId = sponsorship.eventId;
  let foreignEventRows = 0;
  const own = <T extends { eventId: string }>(rows: T[]) => rows.filter(row => {
    if (row.eventId === eventId) return true;
    foreignEventRows += 1;
    return false;
  });

  const purchased = qualifyingAddOnIds(input);
  const foreignPurchases = input.purchases
    .filter(p => p.eventSponsorId !== sponsorship.id || p.addOn.eventId !== eventId).length;

  // A source supplied twice counts once, but only when every copy says the same thing.
  // Otherwise the answer would depend on the order the copies arrived in.
  const byId = new Map<string, Source>();
  const fingerprints = new Map<string, string>();
  for (const source of own(input.sources)) {
    const fingerprint = sourceFingerprint(source);
    const known = fingerprints.get(source.id);
    if (known !== undefined && known !== fingerprint) throw new SponsorEntitlementDataError("conflicting-source-id");
    fingerprints.set(source.id, fingerprint);
    byId.set(source.id, source);
  }
  const applicable: { source: Source; kind: SponsorEntitlementSourceKind; allowances: Source["allowances"] }[] = [];
  const targets = new Set<string>();
  for (const source of [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const kind = kindOf(source);
    const target = `${kind}:${source.tierId ?? source.addOnId ?? source.eventSponsorId}`;
    if (targets.has(target)) throw new SponsorEntitlementDataError("duplicate-source");
    targets.add(target);
    // Check every allowance in this event, whether or not the source applies.
    const allowances = own(source.allowances);
    const seen = new Set<string>();
    for (const allowance of allowances) {
      if (!Number.isInteger(allowance.quantity) || allowance.quantity < 0) {
        throw new SponsorEntitlementDataError("allowance-quantity");
      }
      if (seen.has(allowance.ticketTypeId)) throw new SponsorEntitlementDataError("duplicate-allowance");
      seen.add(allowance.ticketTypeId);
    }
    const applies = kind === "tier" ? source.tierId === sponsorship.tierId
      : kind === "addOn" ? purchased.has(source.addOnId as string)
      : source.eventSponsorId === sponsorship.id;
    if (applies) applicable.push({ source, kind, allowances });
  }

  // Check every ticket rule in this event, whether or not tickets are configured.
  const rules = new Map<string, SponsorEntitlementInput["ticketRules"][number]>();
  for (const rule of own(input.ticketRules)) {
    if (rule.requiredTrainingQuestionId !== null && rule.classification !== "TRAINING") {
      throw new SponsorEntitlementDataError("ticket-rule-training");
    }
    if (rules.has(rule.ticketTypeId)) throw new SponsorEntitlementDataError("duplicate-ticket-rule");
    rules.set(rule.ticketTypeId, rule);
  }

  const ownPolicy = policy && policy.eventId === eventId ? policy : null;
  if (policy && !ownPolicy) foreignEventRows += 1;

  let tickets: ResolvedSponsorEntitlements["tickets"] = { configured: false };
  if (ownPolicy?.ticketsConfigured) {
    const rows = new Map<string, SponsorTicketContribution[]>();
    for (const { source, kind, allowances } of applicable) {
      for (const allowance of allowances) {
        const list = rows.get(allowance.ticketTypeId) ?? [];
        list.push({ sourceId: source.id, kind, quantity: allowance.quantity, applied: true });
        rows.set(allowance.ticketTypeId, list);
      }
    }
    const totals = { conference: 0, training: 0, unclassified: 0 };
    const byTicketType = [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ticketTypeId, list]) => {
      const exception = list.find(c => c.kind === "exception");
      const contributions = list.map(c => ({ ...c, applied: exception ? c.kind === "exception" : true }));
      const limit = contributions.reduce((sum, c) => sum + (c.applied ? c.quantity : 0), 0);
      const rule = rules.get(ticketTypeId);
      const classification = rule?.classification ?? null;
      totals[classification === "CONFERENCE" ? "conference" : classification === "TRAINING" ? "training" : "unclassified"] += limit;
      return {
        ticketTypeId, classification, restricted: rule?.restricted ?? false,
        requiredTrainingQuestionId: rule?.requiredTrainingQuestionId ?? null,
        limit, basis: exception ? "exception" as const : "package" as const, contributions,
      };
    });
    tickets = { configured: true, byTicketType, totals };
  }

  let attendeeReport: ResolvedSponsorEntitlements["attendeeReport"] = { configured: false };
  if (ownPolicy?.reportsConfigured) {
    const decided = applicable.filter(a => a.source.attendeeReportAllowed !== null)
      .map(a => ({ sourceId: a.source.id, kind: a.kind, allowed: a.source.attendeeReportAllowed as boolean }));
    const exception = decided.find(d => d.kind === "exception");
    const deciders = exception ? [exception] : decided;
    const decision: SponsorReportDecision = deciders.length === 0 ? "none"
      : deciders.some(d => !d.allowed) ? "denied" : "allowed";
    attendeeReport = {
      configured: true, decision, deciders,
      basis: deciders.length === 0 ? null : exception ? "exception" : "package",
    };
  }

  return {
    eventId, eventSponsorId: sponsorship.id, tickets, attendeeReport,
    ignored: { foreignEventRows, foreignPurchases },
  };
}

/** The limit for one ticket type. Null means tickets are not configured for the event. */
export function sponsorTicketLimit(resolved: ResolvedSponsorEntitlements, ticketTypeId: string): number | null {
  if (!resolved.tickets.configured) return null;
  return resolved.tickets.byTicketType.find(t => t.ticketTypeId === ticketTypeId)?.limit ?? 0;
}

/** True, false, or null when reports are not configured for the event. Only true permits. */
export function sponsorAttendeeReportAllowed(resolved: ResolvedSponsorEntitlements): boolean | null {
  if (!resolved.attendeeReport.configured) return null;
  return resolved.attendeeReport.decision === "allowed";
}

/** The reads the resolver needs. A Prisma client or transaction client satisfies it. */
export type SponsorEntitlementReader = {
  eventSponsor: { findFirst(args: {
    where: { id: string; eventId: string };
    select: {
      id: true; eventId: true; tierId: true;
      addOns: { select: { eventSponsorId: true; addOnId: true; addOn: { select: { eventId: true } } } };
    };
  }): Promise<(SponsorEntitlementInput["sponsorship"] & { addOns: SponsorEntitlementInput["purchases"] }) | null> };
  sponsorEntitlementPolicy: { findUnique(args: { where: { eventId: string } }): Promise<SponsorEntitlementInput["policy"]> };
  sponsorTicketRule: { findMany(args: { where: { eventId: string } }): Promise<SponsorEntitlementInput["ticketRules"]> };
  sponsorEntitlementSource: { findMany(args: {
    where: { eventId: string };
    include: { allowances: true };
  }): Promise<SponsorEntitlementInput["sources"]> };
};

/**
 * Load and resolve one sponsorship inside one event. Returns null when the
 * sponsorship is not in that event, so a foreign ID resolves to nothing.
 * Authorization is the caller's job. Pass a transaction client when the
 * answer guards a write.
 */
export async function loadSponsorEntitlements(
  db: SponsorEntitlementReader,
  scope: { eventId: string; eventSponsorId: string },
): Promise<ResolvedSponsorEntitlements | null> {
  const { eventId, eventSponsorId } = scope;
  const found = await db.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: {
      id: true, eventId: true, tierId: true,
      addOns: { select: { eventSponsorId: true, addOnId: true, addOn: { select: { eventId: true } } } },
    },
  });
  if (!found || found.eventId !== eventId || found.id !== eventSponsorId) return null;
  const [policy, ticketRules, sources] = await Promise.all([
    db.sponsorEntitlementPolicy.findUnique({ where: { eventId } }),
    db.sponsorTicketRule.findMany({ where: { eventId } }),
    db.sponsorEntitlementSource.findMany({ where: { eventId }, include: { allowances: true } }),
  ]);
  const { addOns, ...sponsorship } = found;
  return resolveSponsorEntitlements({ sponsorship, policy, ticketRules, sources, purchases: addOns });
}
