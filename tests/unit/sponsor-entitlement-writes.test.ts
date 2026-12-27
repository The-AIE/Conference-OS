/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { resolveSponsorEntitlements } from "@/lib/sponsor-entitlements";
import {
  loadSponsorEntitlementEditor,
  retireSponsorEntitlementSource,
  saveSponsorEntitlementPolicy,
  saveSponsorEntitlementSource,
  type SponsorEntitlementWriteDb,
} from "@/lib/sponsor-entitlement-writes";

type Store = {
  events: Set<string>;
  tickets: { id: string; eventId: string; name: string }[];
  tiers: { id: string; eventId: string | null; name: string }[];
  addOns: { id: string; eventId: string; name: string }[];
  sponsorships: { id: string; eventId: string; companyName: string }[];
  policies: Map<string, { eventId: string; ticketsConfigured: boolean; reportsConfigured: boolean }>;
  sources: {
    id: string; eventId: string; tierId: string | null; addOnId: string | null; eventSponsorId: string | null;
    attendeeReportAllowed: boolean | null; approvedByUserId: string | null; approvedAt: Date | null;
    approvalReason: string | null; allowances: { ticketTypeId: string; quantity: number }[];
  }[];
  audits: object[];
  failAudit: boolean;
};

function memoryDb(store: Store): SponsorEntitlementWriteDb {
  const db: SponsorEntitlementWriteDb = {
    $queryRaw: async <T,>() => [] as T,
    $transaction: async fn => {
      const snap = structuredClone({
        policies: [...store.policies.entries()], sources: store.sources, audits: store.audits,
      });
      try { return await fn(db); }
      catch (error) {
        store.policies = new Map(snap.policies);
        store.sources = snap.sources;
        store.audits = snap.audits;
        throw error;
      }
    },
    event: { findUnique: async ({ where }) => store.events.has(where.id) ? { id: where.id } : null },
    sponsorEntitlementPolicy: {
      findUnique: async ({ where }) => store.policies.get(where.eventId) ?? null,
      upsert: async ({ where, create, update }) => {
        const current = store.policies.get(where.eventId);
        const next = current ? { ...current, ...update } : { ...create };
        store.policies.set(where.eventId, next);
        return next;
      },
      updateMany: async ({ where, data }) => {
        const current = store.policies.get(where.eventId);
        if (!current || current.ticketsConfigured !== where.ticketsConfigured ||
            current.reportsConfigured !== where.reportsConfigured) {
          return { count: 0 };
        }
        store.policies.set(where.eventId, { ...current, ...data });
        return { count: 1 };
      },
    },
    sponsorEntitlementSource: {
      findMany: async ({ where }) => structuredClone(store.sources.filter(s => s.eventId === where.eventId)),
      findFirst: async ({ where }) => structuredClone(store.sources.find(s =>
        s.eventId === where.eventId &&
        (where.tierId === undefined || s.tierId === where.tierId) &&
        (where.addOnId === undefined || s.addOnId === where.addOnId) &&
        (where.eventSponsorId === undefined || s.eventSponsorId === where.eventSponsorId)
      ) ?? null),
      create: async ({ data }) => {
        const row = { id: `src-${store.sources.length + 1}`, allowances: [], ...data };
        store.sources.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = store.sources.find(s => s.id === where.id);
        if (!row) throw new Error("missing source");
        Object.assign(row, data);
        return row;
      },
      delete: async ({ where }) => {
        store.sources = store.sources.filter(s => s.id !== where.id);
      },
    },
    sponsorTicketAllowance: {
      deleteMany: async ({ where }) => {
        const row = store.sources.find(s => s.id === where.sourceId && s.eventId === where.eventId);
        if (row) row.allowances = [];
      },
      createMany: async ({ data }) => {
        for (const item of data) {
          store.sources.find(s => s.id === item.sourceId)?.allowances.push({
            ticketTypeId: item.ticketTypeId, quantity: item.quantity,
          });
        }
      },
    },
    ticketType: { findMany: async ({ where }) => store.tickets.filter(t => t.eventId === where.eventId) },
    sponsorTier: { findMany: async ({ where }) => store.tiers.filter(t => t.eventId === where.eventId).map(({ id, name }) => ({ id, name })) },
    sponsorAddOn: { findMany: async ({ where }) => store.addOns.filter(a => a.eventId === where.eventId) },
    eventSponsor: {
      findMany: async ({ where }) => store.sponsorships.filter(s => s.eventId === where.eventId)
        .map(s => ({ id: s.id, sponsor: { companyName: s.companyName } })),
      findFirst: async ({ where }) => {
        const row = store.sponsorships.find(s => s.id === where.id && s.eventId === where.eventId);
        return row ? { id: row.id } : null;
      },
    },
    auditLog: { create: async ({ data }) => {
      if (store.failAudit) throw new Error("audit failed");
      store.audits.push(data);
      return data;
    } },
  };
  return db;
}

function fixture() {
  const store: Store = {
    events: new Set(["event-a", "event-b"]),
    tickets: [
      { id: "ticket-a", eventId: "event-a", name: "Conference" },
      { id: "ticket-b", eventId: "event-b", name: "Other" },
    ],
    tiers: [
      { id: "tier-a", eventId: "event-a", name: "Gold" },
      { id: "tier-global", eventId: null, name: "Global" },
      { id: "tier-b", eventId: "event-b", name: "Away" },
    ],
    addOns: [
      { id: "addon-a", eventId: "event-a", name: "Lunch" },
      { id: "addon-b", eventId: "event-b", name: "Away lunch" },
    ],
    sponsorships: [
      { id: "es-a", eventId: "event-a", companyName: "River Guild" },
      { id: "es-a2", eventId: "event-a", companyName: "River Guild" },
      { id: "es-b", eventId: "event-b", companyName: "Harbor" },
    ],
    policies: new Map(), sources: [], audits: [], failAudit: false,
  };
  return { store, db: memoryDb(store) };
}

const grant = (actorId: string) => async () => actorId;

async function reviewedState(db: SponsorEntitlementWriteDb, eventId = "event-a") {
  return (await loadSponsorEntitlementEditor(db, eventId)).sources[0]?.sourceState ?? null;
}

describe("sponsor entitlement writes (#877)", () => {
  it("saves a tier source without activating either category", async () => {
    const { store, db } = fixture();
    await saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "tier", targetId: "tier-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 0 }], attendeeReportAllowed: false,
    }, async () => "org-1");
    expect(store.policies.get("event-a")).toEqual({
      eventId: "event-a", ticketsConfigured: false, reportsConfigured: false,
    });
    expect(store.sources[0]?.allowances).toEqual([{ ticketTypeId: "ticket-a", quantity: 0 }]);
    expect(store.audits).toHaveLength(1);
    const resolved = resolveSponsorEntitlements({
      sponsorship: { id: "es-a", eventId: "event-a", tierId: "tier-a" },
      policy: store.policies.get("event-a") ?? null,
      ticketRules: [], purchases: [],
      sources: store.sources.map(s => ({ ...s, allowances: s.allowances.map(a => ({ ...a, eventId: s.eventId })) })),
    });
    expect(resolved.tickets).toEqual({ configured: false });
  });

  it("records the acting organizer and reason on an exception", async () => {
    const { store, db } = fixture();
    await saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 2 }], attendeeReportAllowed: true,
      approvalReason: "Synthetic adjustment",
    }, grant("org-1"));
    expect(store.sources[0]).toMatchObject({
      eventSponsorId: "es-a", approvedByUserId: "org-1", approvalReason: "Synthetic adjustment",
    });
    expect(store.sources[0]?.approvedAt).toBeInstanceOf(Date);
  });

  it("rejects a foreign tier, add-on, sponsorship, ticket, or global tier and writes nothing", async () => {
    const { store, db } = fixture();
    const base = {
      eventId: "event-a", actorId: "org-1", expectedSourceState: null,
      allowances: [] as { ticketTypeId: string; quantity: number }[], attendeeReportAllowed: null,
    };
    await expect(saveSponsorEntitlementSource(db, { ...base, kind: "tier", targetId: "tier-b" }, grant("org-1"))).rejects.toThrow(/Tier is not in this event/);
    await expect(saveSponsorEntitlementSource(db, { ...base, kind: "tier", targetId: "tier-global" }, grant("org-1"))).rejects.toThrow(/Tier is not in this event/);
    await expect(saveSponsorEntitlementSource(db, { ...base, kind: "addOn", targetId: "addon-b" }, grant("org-1"))).rejects.toThrow(/Add-on is not in this event/);
    await expect(saveSponsorEntitlementSource(db, { ...base, kind: "exception", targetId: "es-b", approvalReason: "x" }, grant("org-1"))).rejects.toThrow(/Sponsorship is not in this event/);
    await expect(saveSponsorEntitlementSource(db, {
      ...base, kind: "tier", targetId: "tier-a", allowances: [{ ticketTypeId: "ticket-b", quantity: 1 }],
    }, grant("org-1"))).rejects.toThrow(/Ticket type is not in this event/);
    expect(store.sources).toEqual([]);
    expect(store.audits).toEqual([]);
  });

  it("requires an exception reason and refuses a reason on a tier", async () => {
    const { db } = fixture();
    await expect(saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      expectedSourceState: null,
      allowances: [], attendeeReportAllowed: null, approvalReason: "  ",
    }, grant("org-1"))).rejects.toThrow();
    await expect(saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "tier", targetId: "tier-a",
      expectedSourceState: null,
      allowances: [], attendeeReportAllowed: null, approvalReason: "not allowed",
    }, grant("org-1"))).rejects.toThrow(/Only an exception/);
  });

  it("rolls the source back when the audit write fails", async () => {
    const { store, db } = fixture();
    store.failAudit = true;
    await expect(saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "addOn", targetId: "addon-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 1 }], attendeeReportAllowed: null,
    }, grant("org-1"))).rejects.toThrow(/audit failed/);
    expect(store.sources).toEqual([]);
    expect(store.policies.size).toBe(0);
  });

  it("lists only this event after staging an inactive source", async () => {
    const { store, db } = fixture();
    await saveSponsorEntitlementPolicy(db, {
      eventId: "event-a", actorId: "org-1", ticketsConfigured: false, reportsConfigured: false,
    }, grant("org-1"));
    await saveSponsorEntitlementSource(db, {
      eventId: "event-b", actorId: "org-2", kind: "tier", targetId: "tier-b",
      expectedSourceState: null,
      allowances: [], attendeeReportAllowed: null,
    }, grant("org-2"));
    const editor = await loadSponsorEntitlementEditor(db, "event-a");
    expect(editor.policy).toEqual({ ticketsConfigured: false, reportsConfigured: false });
    expect(editor.tiers.map(t => t.id)).toEqual(["tier-a"]);
    expect(editor.sources).toEqual([]);
    expect(store.audits).toHaveLength(2);
  });

  it("refuses source writes when either category is already active", async () => {
    const { store, db } = fixture();
    store.policies.set("event-a", { eventId: "event-a", ticketsConfigured: true, reportsConfigured: true });
    store.sources.push({
      id: "src-tier", eventId: "event-a", tierId: "tier-a", addOnId: null, eventSponsorId: null,
      attendeeReportAllowed: true, approvedByUserId: null, approvedAt: null, approvalReason: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 3 }],
    });
    await expect(saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "tier", targetId: "tier-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 1 }], attendeeReportAllowed: false,
    }, grant("org-1"))).rejects.toThrow(/staging-only/);
    expect(store.sources[0]?.allowances).toEqual([{ ticketTypeId: "ticket-a", quantity: 3 }]);
    expect(store.sources[0]?.attendeeReportAllowed).toBe(true);
    expect(store.audits).toEqual([]);
  });

  it("refuses a policy save that would clear an already-active switch", async () => {
    const { store, db } = fixture();
    store.policies.set("event-a", { eventId: "event-a", ticketsConfigured: true, reportsConfigured: false });
    await expect(saveSponsorEntitlementPolicy(db, {
      eventId: "event-a", actorId: "org-1", ticketsConfigured: false, reportsConfigured: false,
    }, grant("org-1"))).rejects.toThrow(/staging-only/);
    expect(store.policies.get("event-a")).toEqual({
      eventId: "event-a", ticketsConfigured: true, reportsConfigured: false,
    });
    expect(store.audits).toEqual([]);
  });

  it("labels two sponsorships that share a company name with their deal ids", async () => {
    const { db } = fixture();
    const editor = await loadSponsorEntitlementEditor(db, "event-a");
    expect(editor.sponsorships.map(row => row.name)).toEqual([
      "River Guild (es-a)",
      "River Guild (es-a2)",
    ]);
  });

  it("retires a staged exception, keeps the approval in the audit, and writes nothing when the grant changes", async () => {
    const { store, db } = fixture();
    await saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 2 }], attendeeReportAllowed: true,
      approvalReason: "Synthetic adjustment",
    }, grant("org-1"));
    const sourceId = store.sources[0]!.id;
    const approvedAt = store.sources[0]!.approvedAt;
    const expectedSourceState = (await reviewedState(db))!;
    await expect(retireSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      sourceId, expectedSourceState, reason: "Deal ended",
    }, async () => "org-2")).rejects.toThrow(/Authorization changed/);
    expect(store.sources).toHaveLength(1);
    await expect(retireSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      sourceId: "src-replaced", expectedSourceState, reason: "Deal ended",
    }, grant("org-1"))).rejects.toThrow(/source changed/);
    expect(store.sources).toHaveLength(1);
    await retireSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      sourceId, expectedSourceState, reason: "Deal ended",
    }, async () => "org-1");
    expect(store.sources).toEqual([]);
    expect(store.audits.at(-1)).toMatchObject({
      action: "sponsor_entitlement.source_retired",
      actorId: "org-1",
      diff: {
        reason: "Deal ended",
        after: null,
        before: {
          approvedByUserId: "org-1",
          approvedAt,
          approvalReason: "Synthetic adjustment",
          allowances: [{ ticketTypeId: "ticket-a", quantity: 2 }],
        },
      },
    });
  });

  it("retries once after a concurrent first policy insert", async () => {
    const { store, db } = fixture();
    let upserts = 0;
    const original = db.sponsorEntitlementPolicy.upsert;
    db.sponsorEntitlementPolicy.upsert = async args => {
      upserts += 1;
      if (upserts === 1) {
        store.policies.set("event-a", {
          eventId: "event-a", ticketsConfigured: false, reportsConfigured: false,
        });
        throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
      }
      return original(args);
    };
    await saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "tier", targetId: "tier-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 1 }], attendeeReportAllowed: false,
    }, grant("org-1"));
    expect(upserts).toBe(2);
    expect(store.sources).toHaveLength(1);
    expect(store.audits).toHaveLength(1);
  });

  it("rolls back a source save when the grant is revoked after the first recheck", async () => {
    const { store, db } = fixture();
    let checks = 0;
    await expect(saveSponsorEntitlementSource(db, {
      eventId: "event-a", actorId: "org-1", kind: "tier", targetId: "tier-a",
      expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 1 }], attendeeReportAllowed: false,
    }, async () => (++checks === 1 ? "org-1" : null))).rejects.toThrow(/Authorization changed/);
    expect(store.sources).toEqual([]);
    expect(store.audits).toEqual([]);
  });

  it("refuses a stale save after the same source id changes", async () => {
    const { store, db } = fixture();
    const input = {
      eventId: "event-a", actorId: "org-1", kind: "exception" as const, targetId: "es-a",
      allowances: [{ ticketTypeId: "ticket-a", quantity: 2 }], attendeeReportAllowed: null as boolean | null,
      approvalReason: "First approval",
    };
    await saveSponsorEntitlementSource(db, { ...input, expectedSourceState: null }, grant("org-1"));
    const initial = (await loadSponsorEntitlementEditor(db, "event-a")).sources[0]!;
    await saveSponsorEntitlementSource(db, {
      ...input, expectedSourceState: initial.sourceState, actorId: "org-2",
      allowances: [{ ticketTypeId: "ticket-a", quantity: 0 }], attendeeReportAllowed: false,
      approvalReason: "Second approval",
    }, grant("org-2"));
    const latest = (await loadSponsorEntitlementEditor(db, "event-a")).sources[0]!;
    expect(latest.id).toBe(initial.id);
    const before = structuredClone({ sources: store.sources, audits: store.audits });
    await expect(saveSponsorEntitlementSource(db, {
      ...input, expectedSourceState: initial.sourceState,
    }, grant("org-1"))).rejects.toThrow(/source changed/);
    expect({ sources: store.sources, audits: store.audits }).toEqual(before);
    expect(latest.sourceState).not.toBe(initial.sourceState);
    await retireSponsorEntitlementSource(db, {
      eventId: input.eventId, actorId: "org-2", kind: input.kind, targetId: input.targetId,
      sourceId: latest.id, expectedSourceState: latest.sourceState, reason: "Current decision",
    }, grant("org-2"));
    expect(store.sources).toEqual([]);
    expect(store.audits.at(-1)).toMatchObject({
      diff: {
        before: {
          approvalReason: "Second approval",
          allowances: [{ ticketTypeId: "ticket-a", quantity: 0 }],
          attendeeReportAllowed: false,
        },
      },
    });
  });

  it("refuses stale retirement of an in-place edited source", async () => {
    const { store, db } = fixture();
    const input = {
      eventId: "event-a", actorId: "org-1", kind: "tier" as const, targetId: "tier-a",
      allowances: [{ ticketTypeId: "ticket-a", quantity: 3 }], attendeeReportAllowed: null as boolean | null,
    };
    await saveSponsorEntitlementSource(db, { ...input, expectedSourceState: null }, grant("org-1"));
    const initial = (await loadSponsorEntitlementEditor(db, "event-a")).sources[0]!;
    await saveSponsorEntitlementSource(db, {
      ...input, expectedSourceState: initial.sourceState,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 0 }],
    }, grant("org-1"));
    const before = structuredClone({ sources: store.sources, audits: store.audits });
    await expect(retireSponsorEntitlementSource(db, {
      eventId: input.eventId, actorId: input.actorId, kind: input.kind, targetId: input.targetId,
      sourceId: initial.id, expectedSourceState: initial.sourceState, reason: "Old decision",
    }, grant("org-1"))).rejects.toThrow(/source changed/);
    expect({ sources: store.sources, audits: store.audits }).toEqual(before);
  });

  it("refuses to recreate a retired source from a stale save", async () => {
    const { store, db } = fixture();
    const input = {
      eventId: "event-a", actorId: "org-1", kind: "tier" as const, targetId: "tier-a",
      allowances: [] as { ticketTypeId: string; quantity: number }[], attendeeReportAllowed: true as boolean | null,
    };
    await saveSponsorEntitlementSource(db, { ...input, expectedSourceState: null }, grant("org-1"));
    const selected = (await loadSponsorEntitlementEditor(db, "event-a")).sources[0]!;
    await retireSponsorEntitlementSource(db, {
      eventId: input.eventId, actorId: input.actorId, kind: input.kind, targetId: input.targetId,
      sourceId: selected.id, expectedSourceState: selected.sourceState, reason: "Current decision",
    }, grant("org-1"));
    await expect(saveSponsorEntitlementSource(db, {
      ...input, expectedSourceState: selected.sourceState,
    }, grant("org-1"))).rejects.toThrow(/source changed/);
    expect(store.sources).toEqual([]);
    expect(store.audits).toHaveLength(2);
  });

  it("refuses a create after another organizer stages the same target", async () => {
    const { store, db } = fixture();
    const input = {
      eventId: "event-a", actorId: "org-1", kind: "tier" as const, targetId: "tier-a",
      allowances: [{ ticketTypeId: "ticket-a", quantity: 0 }], attendeeReportAllowed: false as boolean | null,
      expectedSourceState: null,
    };
    await saveSponsorEntitlementSource(db, input, grant("org-1"));
    await expect(saveSponsorEntitlementSource(db, {
      ...input, allowances: [], attendeeReportAllowed: null,
    }, grant("org-1"))).rejects.toThrow(/source changed/);
    expect(store.sources[0]?.allowances).toEqual(input.allowances);
    expect(store.audits).toHaveLength(1);
  });

  it("fingerprints state independent of allowance order but not explicit zero or approval attribution", async () => {
    const { store, db } = fixture();
    store.tickets.push({ id: "ticket-a2", eventId: "event-a", name: "Other type" });
    const input = {
      eventId: "event-a", actorId: "org-1", kind: "exception" as const, targetId: "es-a",
      allowances: [{ ticketTypeId: "ticket-a", quantity: 0 }, { ticketTypeId: "ticket-a2", quantity: 1 }],
      attendeeReportAllowed: null as boolean | null, approvalReason: "Original approval", expectedSourceState: null,
    };
    await saveSponsorEntitlementSource(db, input, grant("org-1"));
    const original = (await reviewedState(db))!;
    expect(original).toMatch(/^[a-f0-9]{64}$/);
    const row = store.sources[0]!;
    row.allowances.reverse();
    expect(await reviewedState(db)).toBe(original);
    row.allowances.pop();
    expect(await reviewedState(db)).not.toBe(original);
    row.allowances.push(input.allowances[0]!);
    expect(await reviewedState(db)).toBe(original);
    row.attendeeReportAllowed = false;
    expect(await reviewedState(db)).not.toBe(original);
    row.attendeeReportAllowed = null;
    row.approvedByUserId = "org-2";
    expect(await reviewedState(db)).not.toBe(original);
    row.approvedByUserId = "org-1";
    row.approvedAt = new Date(row.approvedAt!.getTime() + 1);
    expect(await reviewedState(db)).not.toBe(original);
  });

  async function expectLockBeforeReread(operation: "save" | "retire") {
    const { store, db } = fixture();
    const input = {
      eventId: "event-a", actorId: "org-1", kind: "tier" as const, targetId: "tier-a",
      allowances: [{ ticketTypeId: "ticket-a", quantity: 3 }],
      attendeeReportAllowed: false, expectedSourceState: null,
    };
    await saveSponsorEntitlementSource(db, input, grant("org-1"));
    const initial = (await loadSponsorEntitlementEditor(db, "event-a")).sources[0]!;
    const beforeAudits = structuredClone(store.audits);
    const events: string[] = [];
    const originalHold = db.sponsorEntitlementPolicy.updateMany;
    const originalFind = db.sponsorEntitlementSource.findFirst;
    db.sponsorEntitlementPolicy.updateMany = async args => {
      const result = await originalHold(args);
      events.push("policy");
      return result;
    };
    db.sponsorEntitlementSource.findFirst = async args => {
      const observed = await originalFind(args);
      events.push("read");
      if (events.filter(event => event === "read").length === 1) {
        store.sources[0]!.allowances[0]!.quantity = 0;
      }
      return observed;
    };
    db.$queryRaw = async <T,>(query: TemplateStringsArray, ...values: unknown[]) => {
      expect(query.join("?")).toMatch(/SponsorEntitlementSource.*FOR UPDATE/);
      expect(values).toEqual([initial.id]);
      events.push("source lock");
      return [] as T;
    };
    db.$transaction = async fn => fn(db);
    db.sponsorEntitlementSource.update = async () => { throw new Error("unexpected source update"); };
    db.sponsorEntitlementSource.delete = async () => { throw new Error("unexpected source delete"); };
    db.sponsorEntitlementSource.create = async () => { throw new Error("unexpected source create"); };
    db.sponsorTicketAllowance.deleteMany = async () => { throw new Error("unexpected allowance delete"); };
    db.sponsorTicketAllowance.createMany = async () => { throw new Error("unexpected allowance create"); };
    const attempt = operation === "save"
      ? saveSponsorEntitlementSource(db, { ...input, expectedSourceState: initial.sourceState }, grant("org-1"))
      : retireSponsorEntitlementSource(db, {
        eventId: input.eventId, actorId: input.actorId, kind: input.kind, targetId: input.targetId,
        sourceId: initial.id, expectedSourceState: initial.sourceState, reason: "Stale decision",
      }, grant("org-1"));
    await expect(attempt).rejects.toThrow(/source changed/);
    expect(events).toEqual(["policy", "read", "source lock", "read"]);
    expect(store.sources[0]!.allowances).toEqual([{ ticketTypeId: "ticket-a", quantity: 0 }]);
    expect(store.audits).toEqual(beforeAudits);
  }

  it("locks and re-reads before save when the source changes after its first read", async () => {
    await expectLockBeforeReread("save");
  });

  it("locks and re-reads before retire when the source changes after its first read", async () => {
    await expectLockBeforeReread("retire");
  });
});
