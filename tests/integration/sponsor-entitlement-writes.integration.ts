/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";
import {
  loadSponsorEntitlementEditor,
  retireSponsorEntitlementSource,
  saveSponsorEntitlementSource,
  type SponsorEntitlementWriteDb,
} from "@/lib/sponsor-entitlement-writes";
import { describeWithPostgres, waitForPostgresCondition } from "../helpers/postgres-harness";

const grant = (actorId: string) => async () => actorId;

describeWithPostgres("sponsor entitlement write locks (#877)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Entitlement lock proof",
      startDate: new Date(), endDate: new Date(),
    } });
    const ticket = await db.ticketType.create({ data: {
      eventId: event.id, name: "Conference", quantity: 10, price: 0,
    } });
    const tier = await db.sponsorTier.create({ data: {
      eventId: event.id, name: "Gold", price: 0, logoSize: "small", benefits: [],
    } });
    return { db, eventId: event.id, ticketId: ticket.id, tierId: tier.id };
  }

  async function stage(db: SponsorEntitlementWriteDb, eventId: string, tierId: string, ticketId: string) {
    await saveSponsorEntitlementSource(db, {
      eventId, actorId: "org-1", kind: "tier", targetId: tierId,
      expectedSourceState: null,
      allowances: [{ ticketTypeId: ticketId, quantity: 3 }],
      attendeeReportAllowed: false,
    }, grant("org-1"));
    return (await loadSponsorEntitlementEditor(db, eventId)).sources[0]!;
  }

  async function waitForBlockedWriter(sql: pg.Client) {
    await waitForPostgresCondition("second entitlement writer waiting on a lock", async () => {
      const rows = await sql.query(`
        SELECT 1
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND pid <> pg_backend_pid()
      `);
      return rows.rowCount !== null && rows.rowCount > 0;
    }, { timeoutMs: 8_000 });
  }

  it("makes the later save wait, then refuse the winner's committed edit", async () => {
    const { db, eventId, ticketId, tierId } = await fixture();
    const initial = await stage(db as unknown as SponsorEntitlementWriteDb, eventId, tierId, ticketId);
    const holder = getDb().newClient();
    const writer = getDb().newClient();
    const observer = new pg.Client({ connectionString: getDb().databaseUrl });
    await observer.connect();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    try {
      const first = holder.$transaction(async tx => {
        await tx.sponsorEntitlementPolicy.updateMany({
          where: { eventId, ticketsConfigured: false, reportsConfigured: false },
          data: { ticketsConfigured: false, reportsConfigured: false },
        });
        locked();
        await held;
        await tx.sponsorTicketAllowance.updateMany({
          where: { sourceId: initial.id, eventId },
          data: { quantity: 0 },
        });
      });
      await ready;
      const second = saveSponsorEntitlementSource(writer as unknown as SponsorEntitlementWriteDb, {
        eventId, actorId: "org-2", kind: "tier", targetId: tierId,
        expectedSourceState: initial.sourceState,
        allowances: [{ ticketTypeId: ticketId, quantity: 9 }],
        attendeeReportAllowed: true,
      }, grant("org-2"));
      await waitForBlockedWriter(observer);
      release();
      await first;
      await expect(second).rejects.toThrow(/source changed/);
      const source = await db.sponsorEntitlementSource.findFirstOrThrow({
        where: { eventId, tierId }, include: { allowances: true },
      });
      expect(source.allowances).toEqual([expect.objectContaining({ quantity: 0 })]);
      expect(source.attendeeReportAllowed).toBe(false);
      expect(await db.auditLog.count({
        where: { entityId: source.id, actorId: "org-2" },
      })).toBe(0);
    } finally {
      release();
      await observer.end();
      await holder.$disconnect();
      await writer.$disconnect();
    }
  });

  it("makes the later retirement wait, then refuse the winner's committed edit", async () => {
    const { db, eventId, ticketId, tierId } = await fixture();
    const initial = await stage(db as unknown as SponsorEntitlementWriteDb, eventId, tierId, ticketId);
    const holder = getDb().newClient();
    const writer = getDb().newClient();
    const observer = new pg.Client({ connectionString: getDb().databaseUrl });
    await observer.connect();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    try {
      const first = holder.$transaction(async tx => {
        await tx.sponsorEntitlementPolicy.updateMany({
          where: { eventId, ticketsConfigured: false, reportsConfigured: false },
          data: { ticketsConfigured: false, reportsConfigured: false },
        });
        locked();
        await held;
        await tx.sponsorTicketAllowance.updateMany({
          where: { sourceId: initial.id, eventId },
          data: { quantity: 1 },
        });
      });
      await ready;
      const second = retireSponsorEntitlementSource(writer as unknown as SponsorEntitlementWriteDb, {
        eventId, actorId: "org-2", kind: "tier", targetId: tierId,
        sourceId: initial.id, expectedSourceState: initial.sourceState, reason: "Stale decision",
      }, grant("org-2"));
      await waitForBlockedWriter(observer);
      release();
      await first;
      await expect(second).rejects.toThrow(/source changed/);
      expect(await db.sponsorEntitlementSource.count({ where: { eventId, tierId } })).toBe(1);
      expect(await db.auditLog.count({
        where: { action: "sponsor_entitlement.source_retired", actorId: "org-2" },
      })).toBe(0);
    } finally {
      release();
      await observer.end();
      await holder.$disconnect();
      await writer.$disconnect();
    }
  });

  it("lets one concurrent first save win and refuses the other", async () => {
    const { db, eventId, ticketId, tierId } = await fixture();
    const a = getDb().newClient();
    const b = getDb().newClient();
    try {
      const input = {
        eventId, kind: "tier" as const, targetId: tierId,
        expectedSourceState: null,
        allowances: [{ ticketTypeId: ticketId, quantity: 2 }],
        attendeeReportAllowed: false,
      };
      const results = await Promise.allSettled([
        saveSponsorEntitlementSource(a as unknown as SponsorEntitlementWriteDb, {
          ...input, actorId: "org-1",
        }, grant("org-1")),
        saveSponsorEntitlementSource(b as unknown as SponsorEntitlementWriteDb, {
          ...input, actorId: "org-2",
        }, grant("org-2")),
      ]);
      const fulfilled = results.filter(result => result.status === "fulfilled");
      const rejected = results.filter(result => result.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/source changed|Unique constraint|P2002/);
      expect(await db.sponsorEntitlementSource.count({ where: { eventId, tierId } })).toBe(1);
    } finally {
      await a.$disconnect();
      await b.$disconnect();
    }
  });

  it("refuses a source save after either category is already active", async () => {
    const { db, eventId, ticketId, tierId } = await fixture();
    await stage(db as unknown as SponsorEntitlementWriteDb, eventId, tierId, ticketId);
    await db.sponsorEntitlementPolicy.update({
      where: { eventId }, data: { ticketsConfigured: true },
    });
    const current = (await loadSponsorEntitlementEditor(db as unknown as SponsorEntitlementWriteDb, eventId)).sources[0]!;
    await expect(saveSponsorEntitlementSource(db as unknown as SponsorEntitlementWriteDb, {
      eventId, actorId: "org-1", kind: "tier", targetId: tierId,
      expectedSourceState: current.sourceState,
      allowances: [{ ticketTypeId: ticketId, quantity: 1 }],
      attendeeReportAllowed: false,
    }, grant("org-1"))).rejects.toThrow(/staging-only/);
    const source = await db.sponsorEntitlementSource.findFirstOrThrow({
      where: { eventId, tierId }, include: { allowances: true },
    });
    expect(source.allowances).toEqual([expect.objectContaining({ quantity: 3 })]);
  });
});
