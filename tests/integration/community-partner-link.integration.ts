/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const attach = 'UPDATE "EventSponsor" SET "affiliateOrganizationId" = $1 WHERE id = $2';
const wrongEvent = { code: "23503", constraint: "EventSponsor_affiliateOrganizationId_eventId_fkey" };
const duplicate = { code: "23505", constraint: "EventSponsor_affiliateOrganizationId_eventId_key" };

describeWithPostgres("community partner links (#869)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = () => db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(),
    } });
    const [current, other] = await Promise.all([event(), event()]);
    const affiliate = (eventId: string) => db.affiliateOrganization.create({ data: {
      eventId, name: "Community", quota: 4,
    } });
    const [local, foreign] = await Promise.all([affiliate(current.id), affiliate(other.id)]);
    const tier = await db.sponsorTier.create({ data: {
      eventId: current.id, name: "Tier", price: 0, benefits: [], logoSize: "small",
    } });
    const create = () => db.eventSponsor.create({ data: {
      event: { connect: { id: current.id } },
      tier: { connect: { id: tier.id } },
      sponsor: { create: {
        companyName: "Community", contactName: "Contact", contactEmail: "test@example.test",
      } },
    } });
    const [one, two] = await Promise.all([create(), create()]);
    return { db, current, other, local, foreign, one, two };
  }

  async function withSql<T>(run: (sql: pg.Client) => Promise<T>) {
    const sql = new pg.Client({ connectionString: getDb().databaseUrl });
    await sql.connect();
    try {
      return await run(sql);
    } finally {
      await sql.end();
    }
  }

  it("keeps null links independent and rejects foreign affiliates, duplicate links and event moves", async () => {
    const { current, other, local, foreign, one, two } = await fixture();
    await withSql(async sql => {
      const rows = await sql.query('SELECT "affiliateOrganizationId" FROM "EventSponsor" WHERE "eventId" = $1', [current.id]);
      expect(rows.rows.map(row => row.affiliateOrganizationId)).toEqual([null, null]);
      await expect(sql.query(attach, [foreign.id, one.id])).rejects.toMatchObject(wrongEvent);
      await sql.query(attach, [local.id, one.id]);
      await expect(sql.query(attach, [local.id, two.id])).rejects.toMatchObject(duplicate);
      await expect(sql.query('UPDATE "EventSponsor" SET "eventId" = $1 WHERE id = $2', [other.id, one.id]))
        .rejects.toMatchObject(wrongEvent);
      await expect(sql.query('UPDATE "AffiliateOrganization" SET "eventId" = $1, name = $3 WHERE id = $2', [other.id, local.id, "Moved"]))
        .rejects.toMatchObject(wrongEvent);
    });
  });

  it("allows one winner when two sponsorships concurrently claim the same affiliate", async () => {
    const { local, one, two } = await fixture();
    const results = await withSql(a => withSql(b => Promise.allSettled([
      a.query(attach, [local.id, one.id]), b.query(attach, [local.id, two.id]),
    ])));
    expect(results.filter(row => row.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(row => row.status === "rejected")).toMatchObject([{ reason: duplicate }]);
  });

  it("retains each parent independently and allows deletion of a linked event", async () => {
    const { db, current, local, one, two } = await fixture();
    await withSql(async sql => {
      await sql.query(attach, [local.id, one.id]);
      await db.eventSponsor.delete({ where: { id: one.id } });
      expect(await db.affiliateOrganization.findUnique({ where: { id: local.id } })).toEqual(local);
      await sql.query(attach, [local.id, two.id]);
      await db.affiliateOrganization.delete({ where: { id: local.id } });
      expect(await db.eventSponsor.findUnique({ where: { id: two.id } })).toEqual(two);
      const another = await db.affiliateOrganization.create({ data: {
        eventId: current.id, name: "Replacement", quota: 1,
      } });
      await sql.query(attach, [another.id, two.id]);
      await db.event.delete({ where: { id: current.id } });
      expect(await db.eventSponsor.findUnique({ where: { id: two.id } })).toBeNull();
      expect(await db.affiliateOrganization.findUnique({ where: { id: another.id } })).toBeNull();
    });
  });
});
