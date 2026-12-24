/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";
import { readCommunityPartnerLink } from "@/lib/community-partner-link";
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

  it("uses the scoped typed link first and accepts reciprocal notes without backfilling", async () => {
    const { db, current, other, local, foreign, one, two } = await fixture();
    const read = () => readCommunityPartnerLink(db, current.id, one.id);
    const annotate = (notes: string) => db.eventSponsor.update({ where: { id: one.id }, data: { notes } });
    const legacy = encodeCommunityPartnerNotes({ affiliateOrgId: local.id, freeText: "Unchanged" });
    const reverse = encodeCommunityPartnerNotes({ eventSponsorId: one.id });
    expect(await read()).toEqual({ status: "unlinked" });
    expect(await readCommunityPartnerLink(db, "", one.id)).toEqual({ status: "invalid" });
    expect(await readCommunityPartnerLink(db, current.id, "")).toEqual({ status: "invalid" });
    await annotate(legacy);
    expect(await read()).toEqual({ status: "invalid" });
    await db.affiliateOrganization.update({ where: { id: local.id }, data: { notes: reverse } });
    expect(await read()).toEqual({ status: "notes", affiliateOrganizationId: local.id });
    expect(await db.eventSponsor.findUnique({ where: { id: one.id } })).toEqual({ ...one, notes: legacy });

    await withSql(async sql => {
      await sql.query(attach, [local.id, two.id]);
      expect(await read()).toEqual({ status: "invalid" });
      await sql.query(attach, [null, two.id]);
      await sql.query(attach, [local.id, one.id]);
    });
    expect(await read()).toEqual({ status: "typed", affiliateOrganizationId: local.id });
    expect(await readCommunityPartnerLink(db, other.id, one.id)).toEqual({ status: "invalid" });
    await annotate(encodeCommunityPartnerNotes({ affiliateOrgId: local.id, eventSponsorId: two.id }));
    expect(await read()).toEqual({ status: "invalid" });
    await annotate("[cos:communityPartner malformed]");
    expect(await read()).toEqual({ status: "invalid" });
    await annotate(encodeCommunityPartnerNotes({ affiliateOrgId: foreign.id }));
    expect(await read()).toEqual({ status: "invalid" });
    await annotate(legacy + "\n" + encodeCommunityPartnerNotes({ affiliateOrgId: "different" }));
    expect(await read()).toEqual({ status: "invalid" });
    await annotate("Unstructured text");
    await db.affiliateOrganization.update({ where: { id: local.id }, data: { notes: null } });
    expect(await read()).toEqual({ status: "typed", affiliateOrganizationId: local.id });
    await db.affiliateOrganization.update({ where: { id: local.id }, data: {
      notes: encodeCommunityPartnerNotes({ eventSponsorId: two.id }),
    } });
    expect(await read()).toEqual({ status: "invalid" });
    await withSql(sql => sql.query(attach, [null, one.id]));
    await annotate(encodeCommunityPartnerNotes({ affiliateOrgId: foreign.id }));
    await db.affiliateOrganization.update({ where: { id: foreign.id }, data: { notes: reverse } });
    expect(await read()).toEqual({ status: "invalid" });
  });

  it("distinguishes structured markers from ordinary text on both sides of a link", async () => {
    const { db, current, local, one } = await fixture();
    const read = () => readCommunityPartnerLink(db, current.id, one.id);
    const prose = "Mention cos:communityPartner here, even [cos:communityPartner] in an example.";
    const forward = encodeCommunityPartnerNotes({ affiliateOrgId: local.id });
    const reverse = encodeCommunityPartnerNotes({ eventSponsorId: one.id });
    const write = async (sponsorNotes: string, orgNotes: string) => {
      await db.eventSponsor.update({ where: { id: one.id }, data: { notes: sponsorNotes } });
      await db.affiliateOrganization.update({ where: { id: local.id }, data: { notes: orgNotes } });
    };
    await write(forward + "\n" + prose, reverse + "\r\n" + prose);
    expect(await read()).toEqual({ status: "notes", affiliateOrganizationId: local.id });
    await write(prose, prose);
    expect(await read()).toEqual({ status: "unlinked" });
    await withSql(sql => sql.query(attach, [local.id, one.id]));
    expect(await read()).toEqual({ status: "typed", affiliateOrganizationId: local.id });
    for (const [left, right] of [
      [forward + "\n" + forward, reverse],
      [forward + "\u2028" + forward, reverse],
      ["[cos:communityPartner\naffiliateOrgId=" + local.id + "]", reverse],
      [forward, reverse + "\r\n" + reverse],
      [forward, reverse + "\n  [cos:communityPartner wrong]"],
      [forward + "\n[cos:communityPartner", reverse],
      [forward + " " + forward, reverse],
      [forward, "[cos:communityPartner malformed]"],
    ]) {
      await write(left, right);
      expect(await read()).toEqual({ status: "invalid" });
    }
  });

  it("requires an absent or exactly compatible parent key before migration", async () => {
    const preflight = readFileSync("docs/release-architecture/community-partner-link-preflight.sql", "utf8");
    await withSql(async sql => {
      const check = async () => (await sql.query(preflight)).rows[0];
      await sql.query("BEGIN");
      try {
        expect(await check()).toMatchObject({ new_link: false, ready: false });
        await sql.query('ALTER TABLE "EventSponsor" DROP COLUMN "affiliateOrganizationId"');
        expect(await check()).toMatchObject({ index_state: "reuse", ready: true });
        await sql.query('DROP INDEX "AffiliateOrganization_id_eventId_key"');
        expect(await check()).toMatchObject({ index_state: "absent", ready: true });
        await sql.query('CREATE UNIQUE INDEX "AffiliateOrganization_id_eventId_key" ON "AffiliateOrganization" ("eventId", id)');
        expect(await check()).toMatchObject({ index_state: "incompatible", ready: false });
      } finally {
        await sql.query("ROLLBACK");
      }
    });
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
