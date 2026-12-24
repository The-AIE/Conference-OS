/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { expect, it } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const migration = readFileSync("prisma/migrations/20261224150925_sponsor_invite_sponsorship_862/migration.sql", "utf8");
const violation = { code: "23503", constraint: "PartnerOnboardingInvite_eventSponsorId_sponsorId_fkey" };
const insert = `INSERT INTO "PartnerOnboardingInvite"
  ("id", "eventSponsorId", "sponsorId", "email", "clerkKind", "expiresAt", "issuedByUserId", "updatedAt")
  VALUES ($1, $2, $3, 'test@example.test', 'INVITATION', CURRENT_TIMESTAMP, 'issuer', CURRENT_TIMESTAMP)`;
const transfer = 'UPDATE "EventSponsor" SET "sponsorId" = $1 WHERE id = $2';

describeWithPostgres("partner invitation sponsorship integrity (#862)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(),
    } });
    const tier = await db.sponsorTier.create({ data: {
      eventId: event.id, name: "Tier", price: 0, benefits: [], logoSize: "small",
    } });
    const company = () => db.sponsor.create({ data: {
      companyName: "Synthetic", contactName: "Contact", contactEmail: "test@example.test",
    } });
    const [a, b] = await Promise.all([company(), company()]);
    const deal = await db.eventSponsor.create({ data: {
      eventId: event.id, tierId: tier.id, sponsorId: a.id,
    } });
    return { db, a, b, deal };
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

  it("rejects mismatched inserts and transfers in either direction against the named key", async () => {
    const { db, a, b, deal } = await fixture();
    const id = randomUUID();
    await withSql(async sql => {
      await expect(sql.query(insert, [id, deal.id, b.id])).rejects.toMatchObject(violation);
      await sql.query(insert, [id, deal.id, a.id]);
      await expect(sql.query('UPDATE "PartnerOnboardingInvite" SET "sponsorId" = $1 WHERE id = $2',
        [b.id, id])).rejects.toMatchObject(violation);
      await expect(sql.query(transfer, [b.id, deal.id])).rejects.toMatchObject(violation);
    });
    expect(await db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ sponsorId: a.id, eventSponsorId: deal.id });
  });

  it("keeps the company, redemption history and company-only invites after sponsorship deletion", async () => {
    const { db, a, deal } = await fixture();
    const data = {
      sponsorId: a.id, email: a.contactEmail, issuedByUserId: "issuer",
      clerkKind: "INVITATION" as const, expiresAt: new Date(),
    };
    const unlinked = await db.partnerOnboardingInvite.create({ data });
    const linked = await db.partnerOnboardingInvite.create({ data: {
      ...data, eventSponsorId: deal.id, status: "REDEEMED", clerkUserId: "partner", redeemedAt: new Date(),
    } });
    await db.eventSponsor.delete({ where: { id: deal.id } });
    expect(await db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: linked.id } }))
      .toEqual({ ...linked, eventSponsorId: null });
    expect(await db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: unlinked.id } })).toEqual(unlinked);
  });

  it("also preserves history when the composite delete trigger runs first", async () => {
    const { a, deal } = await fixture();
    await withSql(async sql => {
      // Simulate a restore that creates the single-column key last.
      await sql.query("BEGIN");
      try {
        await sql.query(`ALTER TABLE "PartnerOnboardingInvite"
          DROP CONSTRAINT "PartnerOnboardingInvite_eventSponsorId_fkey",
          ADD CONSTRAINT "PartnerOnboardingInvite_eventSponsorId_fkey"
          FOREIGN KEY ("eventSponsorId") REFERENCES "EventSponsor"(id) ON DELETE SET NULL ON UPDATE CASCADE`);
        const id = randomUUID();
        await sql.query(insert, [id, deal.id, a.id]);
        await sql.query('DELETE FROM "EventSponsor" WHERE id = $1', [deal.id]);
        const result = await sql.query('SELECT "eventSponsorId", "sponsorId" FROM "PartnerOnboardingInvite" WHERE id = $1', [id]);
        expect(result.rows).toEqual([{ eventSponsorId: null, sponsorId: a.id }]);
      } finally {
        await sql.query("ROLLBACK");
      }
    });
  });

  it("preflights the actual index definition and counts mismatched rows without changing them", async () => {
    const query = readFileSync("docs/release-architecture/sponsor-invite-preflight.sql", "utf8");
    const { b, deal } = await fixture();
    await withSql(async sql => {
      const check = async () => (await sql.query(query)).rows[0];
      await sql.query("BEGIN");
      try {
        expect(await check()).toMatchObject({ index_state: "reuse", mismatches: "0", ready: true });
        await sql.query('ALTER TABLE "PartnerOnboardingInvite" DROP CONSTRAINT "PartnerOnboardingInvite_eventSponsorId_sponsorId_fkey"');
        await sql.query('DROP INDEX "EventSponsor_id_sponsorId_key"');
        expect(await check()).toMatchObject({ index_state: "absent", ready: true });
        await sql.query('CREATE UNIQUE INDEX "EventSponsor_id_sponsorId_key" ON "EventSponsor" ("sponsorId", id)');
        expect(await check()).toMatchObject({ index_state: "incompatible", ready: false });
        await sql.query('DROP INDEX "EventSponsor_id_sponsorId_key"');
        await sql.query(insert, [randomUUID(), deal.id, b.id]);
        expect(await check()).toMatchObject({ index_state: "absent", mismatches: "1", ready: false });
        await sql.query("SAVEPOINT before_apply");
        await expect(sql.query(migration)).rejects.toMatchObject(violation);
        await sql.query("ROLLBACK TO SAVEPOINT before_apply");
        expect((await check()).mismatches).toBe("1");
      } finally {
        await sql.query("ROLLBACK");
      }
    });
  });

  it("reuses a compatible unique index without disturbing an existing reference", async () => {
    await withSql(async sql => {
      await sql.query("BEGIN");
      try {
        await sql.query('ALTER TABLE "PartnerOnboardingInvite" DROP CONSTRAINT "PartnerOnboardingInvite_eventSponsorId_sponsorId_fkey"');
        await sql.query(`CREATE TABLE existing_reference (
          sponsorship text, company text,
          FOREIGN KEY (sponsorship, company) REFERENCES "EventSponsor" (id, "sponsorId")
        )`);
        const index = async () => (await sql.query(`SELECT '"EventSponsor_id_sponsorId_key"'::regclass::oid AS oid`)).rows[0].oid;
        const before = await index();
        await sql.query(migration);
        expect(await index()).toBe(before);
        expect((await sql.query(`SELECT conname FROM pg_constraint
          WHERE conindid = $1 AND contype = 'f' ORDER BY conname`, [before])).rows).toEqual([
          { conname: violation.constraint },
          { conname: "existing_reference_sponsorship_company_fkey" },
        ]);
      } finally {
        await sql.query("ROLLBACK");
      }
    });
  });

  it("serializes an invite and a concurrent change of sponsor without transferring the invite", async () => {
    const { db, a, b, deal } = await fixture();
    const id = randomUUID();
    const results = await withSql(writer => withSql(peer => Promise.allSettled([
      writer.query(insert, [id, deal.id, a.id]),
      peer.query(transfer, [b.id, deal.id]),
    ])));
    expect(results.filter(result => result.status === "rejected"))
      .toMatchObject([{ reason: violation }]);
    const owner = await db.eventSponsor.findUniqueOrThrow({ where: { id: deal.id } });
    const invite = await db.partnerOnboardingInvite.findUnique({ where: { id } });
    if (results[0].status === "fulfilled") {
      expect(owner.sponsorId).toBe(a.id);
      expect(invite).toMatchObject({ sponsorId: a.id, eventSponsorId: deal.id });
    } else {
      expect(owner.sponsorId).toBe(b.id);
      expect(invite).toBeNull();
    }
  });
});
