/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  loadSponsorEntitlements, qualifyingAddOnIds, resolveSponsorEntitlements, sponsorAttendeeReportAllowed,
  sponsorTicketLimit, SponsorEntitlementDataError,
  type SponsorEntitlementInput, type SponsorEntitlementReader,
} from "@/lib/sponsor-entitlements";

// Compile-time proof that a real client and a transaction client both satisfy the reader.
export const acceptsPrismaClients = (db: PrismaClient, tx: Prisma.TransactionClient): SponsorEntitlementReader[] => [db, tx];

// Synthetic records only. No quantity here reflects a real package.
type Source = SponsorEntitlementInput["sources"][number];
const E = "event-a";
const approval = {
  approvedByUserId: "organizer-1", approvedAt: new Date("2026-12-01T12:00:00Z"), approvalReason: "Synthetic adjustment",
};
const noApproval = { approvedByUserId: null, approvedAt: null, approvalReason: null };

function source(id: string, target: Partial<Source>, allowances: Record<string, number> = {}, eventId = E): Source {
  return {
    id, eventId, tierId: null, addOnId: null, eventSponsorId: null, attendeeReportAllowed: null, ...noApproval,
    ...target,
    allowances: Object.entries(allowances).map(([ticketTypeId, quantity]) => ({ ticketTypeId, eventId, quantity })),
  };
}
const tier = (allowances?: Record<string, number>, extra: Partial<Source> = {}) =>
  source("src-tier", { tierId: "tier-1", ...extra }, allowances);
const addOn = (n: number, allowances?: Record<string, number>, extra: Partial<Source> = {}) =>
  source(`src-addon-${n}`, { addOnId: `addon-${n}`, ...extra }, allowances);
const exception = (allowances?: Record<string, number>, extra: Partial<Source> = {}) =>
  source("src-exception", { eventSponsorId: "es-1", ...approval, ...extra }, allowances);
const purchase = (n: number, eventSponsorId = "es-1", eventId = E) =>
  ({ paid: true, eventSponsorId, addOnId: `addon-${n}`, addOn: { eventId } });
const rule = (ticketTypeId: string, classification: "CONFERENCE" | "TRAINING" | null, extra = {}) =>
  ({ ticketTypeId, eventId: E, classification, restricted: false, requiredTrainingQuestionId: null, ...extra });

function input(over: Partial<SponsorEntitlementInput> = {}): SponsorEntitlementInput {
  return {
    sponsorship: { id: "es-1", eventId: E, tierId: "tier-1" },
    policy: { eventId: E, ticketsConfigured: true, reportsConfigured: true },
    ticketRules: [], sources: [], purchases: [], ...over,
  };
}
const resolve = (over?: Partial<SponsorEntitlementInput>) => resolveSponsorEntitlements(input(over));
function tickets(over?: Partial<SponsorEntitlementInput>) {
  const resolved = resolve(over).tickets;
  if (!resolved.configured) throw new Error("expected configured tickets");
  return resolved;
}
function report(over?: Partial<SponsorEntitlementInput>) {
  const resolved = resolve(over).attendeeReport;
  if (!resolved.configured) throw new Error("expected configured reports");
  return resolved;
}
const limits = (over?: Partial<SponsorEntitlementInput>) =>
  Object.fromEntries(tickets(over).byTicketType.map(t => [t.ticketTypeId, t.limit]));

describe("configuration state", () => {
  it("reports an event with no policy as unconfigured even when grants are supplied", () => {
    const resolved = resolve({ policy: null, sources: [tier({ conf: 4 }, { attendeeReportAllowed: true })] });
    expect(resolved.tickets).toEqual({ configured: false });
    expect(resolved.attendeeReport).toEqual({ configured: false });
    expect(sponsorTicketLimit(resolved, "conf")).toBeNull();
    expect(sponsorAttendeeReportAllowed(resolved)).toBeNull();
  });

  it("resolves tickets and reports independently", () => {
    const sources = [tier({ conf: 4 }, { attendeeReportAllowed: true })];
    const onlyTickets = resolve({ policy: { eventId: E, ticketsConfigured: true, reportsConfigured: false }, sources });
    expect(sponsorTicketLimit(onlyTickets, "conf")).toBe(4);
    expect(onlyTickets.attendeeReport).toEqual({ configured: false });
    const onlyReports = resolve({ policy: { eventId: E, ticketsConfigured: false, reportsConfigured: true }, sources });
    expect(onlyReports.tickets).toEqual({ configured: false });
    expect(sponsorAttendeeReportAllowed(onlyReports)).toBe(true);
  });

  it("gives a configured event with no applicable grant no allowance, not prior behavior", () => {
    const resolved = resolve();
    expect(resolved.tickets).toEqual({
      configured: true, byTicketType: [], totals: { conference: 0, training: 0, unclassified: 0 },
    });
    expect(sponsorTicketLimit(resolved, "conf")).toBe(0);
    expect(resolved.attendeeReport).toEqual({ configured: true, decision: "none", basis: null, deciders: [] });
    expect(sponsorAttendeeReportAllowed(resolved)).toBe(false);
  });

  it("ignores a policy that belongs to another event", () => {
    const resolved = resolve({ policy: { eventId: "event-b", ticketsConfigured: true, reportsConfigured: true } });
    expect(resolved.tickets).toEqual({ configured: false });
    expect(resolved.ignored.foreignEventRows).toBe(1);
  });
});

describe("ticket allowances", () => {
  it("keeps conference, training and unclassified ticket types separate", () => {
    const resolved = tickets({
      ticketRules: [
        rule("conf", "CONFERENCE"),
        rule("train", "TRAINING", { restricted: true, requiredTrainingQuestionId: "q-1" }),
        rule("named-training-but-unclassified", null),
      ],
      sources: [tier({ conf: 4, train: 1, "named-training-but-unclassified": 2, "no-rule": 3 })],
    });
    expect(resolved.totals).toEqual({ conference: 4, training: 1, unclassified: 5 });
    expect(resolved.byTicketType.map(t => [t.ticketTypeId, t.classification, t.restricted, t.requiredTrainingQuestionId]))
      .toEqual([
        ["conf", "CONFERENCE", false, null],
        ["named-training-but-unclassified", null, false, null],
        ["no-rule", null, false, null],
        ["train", "TRAINING", true, "q-1"],
      ]);
  });

  it("adds a purchased add-on to the tier once, however often the rows are supplied", () => {
    const sources = [tier({ conf: 4 }), addOn(1, { conf: 2, train: 1 })];
    expect(limits({ sources })).toEqual({ conf: 4 });
    expect(limits({ sources, purchases: [purchase(1)] })).toEqual({ conf: 6, train: 1 });
    expect(limits({ sources: [...sources, ...sources], purchases: [purchase(1), purchase(1)] }))
      .toEqual({ conf: 6, train: 1 });
    expect(tickets({ sources, purchases: [purchase(1)] }).byTicketType[0]).toMatchObject({
      basis: "package",
      contributions: [
        { sourceId: "src-addon-1", kind: "addOn", quantity: 2, applied: true },
        { sourceId: "src-tier", kind: "tier", quantity: 4, applied: true },
      ],
    });
  });

  it("counts each of several purchased add-ons and no unpurchased one", () => {
    const sources = [tier({ conf: 1 }), addOn(1, { conf: 2 }), addOn(2, { conf: 3 }), addOn(3, { conf: 50 })];
    expect(limits({ sources, purchases: [purchase(1), purchase(2)] })).toEqual({ conf: 6 });
  });

  it("applies only the source for the sponsorship's own tier", () => {
    const other = source("src-other-tier", { tierId: "tier-2" }, { conf: 9 });
    expect(limits({ sources: [tier({ conf: 4 }), other] })).toEqual({ conf: 4 });
    expect(limits({ sources: [other] })).toEqual({});
  });

  it("distinguishes an explicit zero from a ticket type nobody named", () => {
    const resolved = tickets({ sources: [tier({ conf: 0 })] });
    expect(resolved.byTicketType).toEqual([{
      ticketTypeId: "conf", classification: null, restricted: false, requiredTrainingQuestionId: null,
      limit: 0, basis: "package", contributions: [{ sourceId: "src-tier", kind: "tier", quantity: 0, applied: true }],
    }]);
    expect(limits({ sources: [tier({ conf: 0 }), addOn(1, { conf: 2 })], purchases: [purchase(1)] })).toEqual({ conf: 2 });
    expect(limits({ sources: [addOn(1, { conf: 0 })], purchases: [purchase(1)] })).toEqual({ conf: 0 });
  });

  it("lets an approved exception replace the package total for the ticket types it names only", () => {
    const sources = [tier({ conf: 4, train: 1 }), addOn(1, { conf: 2 }), exception({ conf: 1, vip: 2 })];
    const resolved = tickets({ sources, purchases: [purchase(1)] });
    expect(Object.fromEntries(resolved.byTicketType.map(t => [t.ticketTypeId, [t.limit, t.basis]])))
      .toEqual({ conf: [1, "exception"], train: [1, "package"], vip: [2, "exception"] });
    expect(resolved.byTicketType[0].contributions).toEqual([
      { sourceId: "src-addon-1", kind: "addOn", quantity: 2, applied: false },
      { sourceId: "src-exception", kind: "exception", quantity: 1, applied: true },
      { sourceId: "src-tier", kind: "tier", quantity: 4, applied: false },
    ]);
    expect(limits({ sources: [tier({ conf: 4 }), exception({ conf: 0 })] })).toEqual({ conf: 0 });
    expect(limits({ sources: [tier({ conf: 4 }), exception({ conf: 9 })] })).toEqual({ conf: 9 });
  });

  it("scopes an exception to its own sponsorship", () => {
    const theirs = exception({ conf: 9 }, { eventSponsorId: "es-2" });
    expect(limits({ sources: [tier({ conf: 4 }), theirs] })).toEqual({ conf: 4 });
  });

  it("returns to the package once an exception is removed", () => {
    const sources = [tier({ conf: 4 }), exception({ conf: 0 })];
    expect(limits({ sources })).toEqual({ conf: 0 });
    expect(limits({ sources: sources.slice(0, 1) })).toEqual({ conf: 4 });
  });
});

describe("attendee report", () => {
  const decision = (over?: Partial<SponsorEntitlementInput>) => report(over).decision;

  it("separates no decision, an explicit denial and an allowance", () => {
    expect(decision({ sources: [tier()] })).toBe("none");
    expect(decision({ sources: [tier({}, { attendeeReportAllowed: false })] })).toBe("denied");
    expect(decision({ sources: [tier({}, { attendeeReportAllowed: true })] })).toBe("allowed");
    for (const allowed of [null, false, true]) {
      const resolved = resolve({ sources: [tier({}, { attendeeReportAllowed: allowed })] });
      expect(sponsorAttendeeReportAllowed(resolved)).toBe(allowed === true);
    }
  });

  it("allows through a purchased add-on when the tier records no decision", () => {
    const sources = [tier(), addOn(1, {}, { attendeeReportAllowed: true })];
    expect(decision({ sources })).toBe("none");
    expect(report({ sources, purchases: [purchase(1)] })).toEqual({
      configured: true, decision: "allowed", basis: "package",
      deciders: [{ sourceId: "src-addon-1", kind: "addOn", allowed: true }],
    });
  });

  it("keeps an explicit package denial over an overlapping allowance", () => {
    const purchases = [purchase(1)];
    expect(decision({ sources: [tier({}, { attendeeReportAllowed: false }), addOn(1, {}, { attendeeReportAllowed: true })], purchases }))
      .toBe("denied");
    expect(decision({ sources: [tier({}, { attendeeReportAllowed: true }), addOn(1, {}, { attendeeReportAllowed: false })], purchases }))
      .toBe("denied");
  });

  it("lets a decision on the approved exception win in either direction", () => {
    const denied = tier({}, { attendeeReportAllowed: false });
    const allowed = tier({}, { attendeeReportAllowed: true });
    expect(report({ sources: [denied, exception({}, { attendeeReportAllowed: true })] })).toEqual({
      configured: true, decision: "allowed", basis: "exception",
      deciders: [{ sourceId: "src-exception", kind: "exception", allowed: true }],
    });
    expect(decision({ sources: [allowed, exception({}, { attendeeReportAllowed: false })] })).toBe("denied");
    expect(decision({ sources: [denied, exception({ conf: 2 })] })).toBe("denied");
    expect(decision({ sources: [allowed, exception({}, { attendeeReportAllowed: false, eventSponsorId: "es-2" })] }))
      .toBe("allowed");
  });

  it("does not let a ticket allowance imply report access", () => {
    expect(decision({ sources: [tier({ conf: 10 })] })).toBe("none");
  });
});

describe("foreign and inconsistent rows", () => {
  it("never applies sources, allowances or rules from another event", () => {
    const foreignTier = source("src-foreign", { tierId: "tier-1", attendeeReportAllowed: true }, { conf: 9 }, "event-b");
    const mixed = tier({ conf: 4 });
    mixed.allowances.push({ ticketTypeId: "train", eventId: "event-b", quantity: 7 });
    const resolved = resolve({
      sources: [foreignTier, mixed],
      ticketRules: [{ ...rule("conf", "TRAINING"), eventId: "event-b" }],
    });
    expect(resolved.tickets).toMatchObject({
      byTicketType: [{ ticketTypeId: "conf", limit: 4, classification: null }],
      totals: { conference: 0, training: 0, unclassified: 4 },
    });
    expect(resolved.attendeeReport).toMatchObject({ decision: "none" });
    expect(resolved.ignored.foreignEventRows).toBe(3);
  });

  it("counts only purchases by this sponsorship of an add-on in this event", () => {
    const sources = [addOn(1, { conf: 2 }, { attendeeReportAllowed: true })];
    for (const purchases of [[purchase(1, "es-2")], [purchase(1, "es-1", "event-b")]]) {
      const resolved = resolve({ sources, purchases });
      expect(sponsorTicketLimit(resolved, "conf")).toBe(0);
      expect(sponsorAttendeeReportAllowed(resolved)).toBe(false);
      expect(resolved.ignored.foreignPurchases).toBe(1);
      expect(qualifyingAddOnIds(input({ purchases })).size).toBe(0);
    }
  });

  it("throws rather than resolve rows that break a storage invariant", () => {
    const negative = tier({ conf: -1 });
    const fractional = tier({ conf: 1.5 });
    const repeated = tier({ conf: 1 });
    repeated.allowances.push({ ticketTypeId: "conf", eventId: E, quantity: 2 });
    const cases: [string, Source[]][] = [
      ["source-target", [source("s", {})]],
      ["source-target", [source("s", { tierId: "tier-1", addOnId: "addon-1" })]],
      ["exception-approval", [exception({}, noApproval)]],
      ["exception-approval", [exception({}, { approvalReason: "  " })]],
      ["exception-approval", [exception({}, { approvedAt: new Date("invalid") })]],
      ["duplicate-source", [tier({ conf: 1 }), source("src-tier-again", { tierId: "tier-1" }, { conf: 1 })]],
      ["duplicate-source", [exception({ conf: 1 }), source("src-exception-again", { eventSponsorId: "es-1", ...approval })]],
      ["allowance-quantity", [negative]],
      ["allowance-quantity", [fractional]],
      ["duplicate-allowance", [repeated]],
    ];
    for (const [reason, sources] of cases) {
      let thrown: unknown;
      try { resolve({ sources }); } catch (error) { thrown = error; }
      expect(thrown, reason).toBeInstanceOf(SponsorEntitlementDataError);
      expect((thrown as SponsorEntitlementDataError).reason).toBe(reason);
    }
  });

  it("checks allowances on sources that do not apply and when tickets are not configured", () => {
    const repeated = (target: Partial<Source>) => {
      const built = source("src-other", target, { conf: 1 });
      built.allowances.push({ ticketTypeId: "conf", eventId: E, quantity: 2 });
      return built;
    };
    const inapplicable: [string, Source][] = [
      ["allowance-quantity", source("src-other", { tierId: "tier-2" }, { conf: -1 })],
      ["allowance-quantity", source("src-other", { addOnId: "addon-9" }, { conf: 0.5 })],
      ["allowance-quantity", source("src-other", { eventSponsorId: "es-2", ...approval }, { conf: -3 })],
      ["duplicate-allowance", repeated({ tierId: "tier-2" })],
      ["duplicate-allowance", repeated({ addOnId: "addon-9" })],
    ];
    const policies = [
      { eventId: E, ticketsConfigured: true, reportsConfigured: true },
      { eventId: E, ticketsConfigured: false, reportsConfigured: false },
      null,
    ];
    for (const policy of policies) {
      for (const [reason, bad] of inapplicable) {
        let thrown: unknown;
        try { resolve({ policy, sources: [tier({ conf: 4 }), bad] }); } catch (error) { thrown = error; }
        expect((thrown as SponsorEntitlementDataError | undefined)?.reason, `${reason} ${JSON.stringify(policy)}`).toBe(reason);
      }
      expect(() => resolve({ policy, sources: [tier({ conf: -1 })] })).toThrow(SponsorEntitlementDataError);
    }
  });

  it("rejects a ticket rule that requires a training question without the training class", () => {
    const sources = [tier({ conf: 4 })];
    const policies = [input().policy, { eventId: E, ticketsConfigured: false, reportsConfigured: true }, null];
    for (const policy of policies) {
      for (const classification of ["CONFERENCE", null] as const) {
        let thrown: unknown;
        try {
          resolve({ policy, sources, ticketRules: [rule("conf", classification, { requiredTrainingQuestionId: "q-1" })] });
        } catch (error) { thrown = error; }
        expect((thrown as SponsorEntitlementDataError | undefined)?.reason).toBe("ticket-rule-training");
      }
    }
    // A rule nobody holds an allowance for is still checked.
    expect(() => resolve({ sources, ticketRules: [rule("unused", "CONFERENCE", { requiredTrainingQuestionId: "q-1" })] }))
      .toThrow(SponsorEntitlementDataError);
    expect(limits({ sources, ticketRules: [rule("conf", "TRAINING", { requiredTrainingQuestionId: "q-1" })] }))
      .toEqual({ conf: 4 });
  });

  it("rejects two rules for one ticket type", () => {
    let thrown: unknown;
    try { resolve({ ticketRules: [rule("conf", "CONFERENCE"), rule("conf", "TRAINING")] }); } catch (error) { thrown = error; }
    expect((thrown as SponsorEntitlementDataError | undefined)?.reason).toBe("duplicate-ticket-rule");
  });

  it("ignores and counts foreign rows whatever the configuration or applicability", () => {
    const foreignRule = { ...rule("conf", "CONFERENCE", { requiredTrainingQuestionId: "q-1" }), eventId: "event-b" };
    const otherTier = source("src-other", { tierId: "tier-2" }, { conf: 1 });
    otherTier.allowances.push(
      { ticketTypeId: "conf", eventId: "event-b", quantity: -5 },
      { ticketTypeId: "conf", eventId: "event-b", quantity: 2.5 },
    );
    const foreignSource = source("src-foreign", { tierId: "tier-1", addOnId: "addon-1" }, { conf: -1 }, "event-b");
    const over = { sources: [tier({ conf: 4 }), otherTier, foreignSource], ticketRules: [foreignRule] };
    const policies = [
      input().policy,
      { eventId: E, ticketsConfigured: false, reportsConfigured: false },
      null,
    ];
    for (const policy of policies) {
      const resolved = resolve({ ...over, policy });
      // One foreign rule, two foreign allowances under an in-event source, one foreign source.
      expect(resolved.ignored.foreignEventRows, JSON.stringify(policy)).toBe(4);
      if (resolved.tickets.configured) {
        expect(resolved.tickets.byTicketType).toMatchObject([{ ticketTypeId: "conf", limit: 4, classification: null }]);
      }
    }
    expect(resolve({ ...over, policy: { eventId: "event-b", ticketsConfigured: true, reportsConfigured: true } })
      .ignored.foreignEventRows).toBe(5);
  });

  it("rejects copies of one source ID that disagree, in either order and any configuration", () => {
    const reasonFor = (over: Partial<SponsorEntitlementInput>) => {
      try { resolve(over); } catch (error) { return (error as SponsorEntitlementDataError).reason; }
      return "resolved";
    };
    const pairs: [string, Source, Source][] = [
      ["quantity", tier({ conf: 2 }), tier({ conf: 9 })],
      ["report decision", tier({ conf: 2 }, { attendeeReportAllowed: true }), tier({ conf: 2 }, { attendeeReportAllowed: false })],
      ["masked negative", tier({ conf: -1 }), tier({ conf: 4 })],
      ["extra allowance", tier({ conf: 2 }), tier({ conf: 2, train: 1 })],
      ["target", tier({ conf: 2 }), { ...tier({ conf: 2 }), tierId: "tier-2" }],
      ["approval", exception({ conf: 1 }), exception({ conf: 1 }, { approvalReason: "Another reason" })],
      ["inapplicable source", source("src-other", { tierId: "tier-2" }, { conf: 1 }), source("src-other", { tierId: "tier-2" }, { conf: 3 })],
    ];
    const policies = [input().policy, { eventId: E, ticketsConfigured: false, reportsConfigured: false }, null];
    for (const policy of policies) {
      for (const [label, first, second] of pairs) {
        for (const sources of [[first, second], [second, first]]) {
          expect(reasonFor({ policy, sources }), `${label} ${JSON.stringify(policy)}`).toBe("conflicting-source-id");
        }
      }
    }
  });

  it("still counts identical copies once and ignores a conflicting copy from another event", () => {
    const reordered = tier({ conf: 4, train: 1 });
    reordered.allowances.reverse();
    expect(limits({ sources: [tier({ conf: 4, train: 1 }), reordered, tier({ conf: 4, train: 1 })] }))
      .toEqual({ conf: 4, train: 1 });
    expect(limits({ sources: [exception({ conf: 3 }), exception({ conf: 3 })] })).toEqual({ conf: 3 });
    // Identical copies that are both invalid are still rejected for what is wrong with them.
    expect(() => resolve({ sources: [tier({ conf: -1 }), tier({ conf: -1 })] })).toThrow(/allowance-quantity/);
    const foreignCopy = source("src-tier", { tierId: "tier-1", attendeeReportAllowed: true }, { conf: 99 }, "event-b");
    for (const sources of [[tier({ conf: 4 }), foreignCopy], [foreignCopy, tier({ conf: 4 })]]) {
      const resolved = resolve({ sources });
      expect(sponsorTicketLimit(resolved, "conf")).toBe(4);
      expect(sponsorAttendeeReportAllowed(resolved)).toBe(false);
      expect(resolved.ignored.foreignEventRows).toBe(1);
    }
  });

  it("rejects an unapproved exception even for another sponsorship in the event", () => {
    expect(() => resolve({ sources: [tier({ conf: 4 }), exception({}, { ...noApproval, eventSponsorId: "es-2" })] }))
      .toThrow(SponsorEntitlementDataError);
  });

  it("does not mutate its input", () => {
    const frozen = input({ sources: [tier({ conf: 4 }), exception({ conf: 1 })], purchases: [purchase(1)] });
    const before = structuredClone(frozen);
    resolveSponsorEntitlements(frozen);
    expect(frozen).toEqual(before);
  });
});

describe("loadSponsorEntitlements", () => {
  function reader(sponsorships: (SponsorEntitlementInput["sponsorship"] & { addOns: SponsorEntitlementInput["purchases"] })[]) {
    const calls: unknown[] = [];
    const sources = [tier({ conf: 4 }), addOn(1, { conf: 2 }), source("src-b", { tierId: "tier-1" }, { conf: 99 }, "event-b")];
    const db: SponsorEntitlementReader = {
      eventSponsor: { findFirst: async args => {
        calls.push(args);
        return sponsorships.find(s => s.id === args.where.id && s.eventId === args.where.eventId) ?? null;
      } },
      sponsorEntitlementPolicy: { findUnique: async args => {
        calls.push(args);
        return args.where.eventId === E ? { eventId: E, ticketsConfigured: true, reportsConfigured: false } : null;
      } },
      sponsorTicketRule: { findMany: async args => { calls.push(args); return [rule("conf", "CONFERENCE")]; } },
      sponsorEntitlementSource: { findMany: async args => {
        calls.push(args);
        return sources.filter(s => s.eventId === args.where.eventId);
      } },
    };
    return { db, calls };
  }
  const sponsorship = { id: "es-1", eventId: E, tierId: "tier-1", addOns: [purchase(1)] };

  it("selects payment state and excludes unpaid quantities through the loader", async () => {
    const row = { ...sponsorship, addOns: [{ ...purchase(1), paid: false }] };
    const { db, calls } = reader([row]);
    const resolved = await loadSponsorEntitlements(db, { eventId: E, eventSponsorId: "es-1" });
    expect(calls[0]).toMatchObject({ select: { addOns: { select: { paid: true } } } });
    expect(resolved?.tickets).toMatchObject({ byTicketType: [{ ticketTypeId: "conf", limit: 4 }] });
  });

  it("resolves a sponsorship from event-scoped reads", async () => {
    const { db, calls } = reader([sponsorship]);
    const resolved = await loadSponsorEntitlements(db, { eventId: E, eventSponsorId: "es-1" });
    expect(resolved).toMatchObject({
      eventId: E, eventSponsorId: "es-1", attendeeReport: { configured: false },
      tickets: { byTicketType: [{ ticketTypeId: "conf", limit: 6, classification: "CONFERENCE" }] },
      ignored: { foreignEventRows: 0, foreignPurchases: 0 },
    });
    expect(calls.slice(1)).toEqual([
      { where: { eventId: E } }, { where: { eventId: E } }, { where: { eventId: E }, include: { allowances: true } },
    ]);
  });

  it("returns null and reads no configuration for a sponsorship outside the event", async () => {
    for (const scope of [{ eventId: "event-b", eventSponsorId: "es-1" }, { eventId: E, eventSponsorId: "missing" }]) {
      const { db, calls } = reader([sponsorship]);
      expect(await loadSponsorEntitlements(db, scope)).toBeNull();
      expect(calls).toHaveLength(1);
    }
  });

  it("does not trust a row that fails the requested scope", async () => {
    const { db } = reader([]);
    db.eventSponsor.findFirst = async () => ({ ...sponsorship, eventId: "event-b" });
    expect(await loadSponsorEntitlements(db, { eventId: E, eventSponsorId: "es-1" })).toBeNull();
  });
});

describe("only paid purchases activate package benefits (#877)", () => {
  const unpaid = { ...purchase(1), paid: false };
  const paid = { ...purchase(1), paid: true };
  const grant = addOn(1, { conf: 2 }, { attendeeReportAllowed: true });
  const deny = addOn(1, {}, { attendeeReportAllowed: false });
  it("does not grant tickets or report access on an unpaid purchase", () => {
    const r = resolve({ sources: [grant], purchases: [unpaid] });
    expect([sponsorTicketLimit(r, "conf"), sponsorAttendeeReportAllowed(r)]).toEqual([0, false]);
  });
  it("does not let an unpaid negative override a tier permission", () => {
    const sources = [tier({}, { attendeeReportAllowed: true }), deny];
    expect(sponsorAttendeeReportAllowed(resolve({ sources, purchases: [unpaid] }))).toBe(true);
    expect(sponsorAttendeeReportAllowed(resolve({ sources, purchases: [paid] }))).toBe(false);
  });
  it("counts a paid add-on once alongside the tier and ignores an unpaid second add-on", () => {
    const sources = [tier({ conf: 4 }), grant, addOn(2, { conf: 8 }, { attendeeReportAllowed: false })];
    const purchases = [paid, paid, { ...purchase(2), paid: false }];
    const r = resolve({ sources, purchases });
    expect([sponsorTicketLimit(r, "conf"), sponsorAttendeeReportAllowed(r)]).toEqual([6, true]);
  });
  it("preserves an approved scoped exception without activating other unpaid benefits", () => {
    const sources = [grant, exception({ train: 1 }, { attendeeReportAllowed: false })];
    const r = resolve({ sources, purchases: [unpaid] });
    expect([sponsorTicketLimit(r, "train"), sponsorTicketLimit(r, "conf"), sponsorAttendeeReportAllowed(r)]).toEqual([1, 0, false]);
  });
  it("allows only the explicit approved replacement, including zero", () => {
    const sources = [tier({ conf: 4, train: 2 }), deny, exception({ conf: 0 }, { attendeeReportAllowed: true })];
    const r = resolve({ sources, purchases: [paid] });
    expect([sponsorTicketLimit(r, "conf"), sponsorTicketLimit(r, "train"), sponsorAttendeeReportAllowed(r)]).toEqual([0, 2, true]);
  });
  it("never grants on a foreign paid purchase or missing policy", () => {
    for (const p of [purchase(1, "es-2"), purchase(1, "es-1", "event-b")]) {
      const r = resolve({ sources: [grant], purchases: [{ ...p, paid: true }] });
      expect([sponsorTicketLimit(r, "conf"), sponsorAttendeeReportAllowed(r)]).toEqual([0, false]);
    }
    const r = resolve({ policy: null, sources: [grant], purchases: [paid] });
    expect(sponsorAttendeeReportAllowed(r)).toBeNull();
    expect(sponsorTicketLimit(r, "conf")).toBeNull();
  });
});
