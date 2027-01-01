/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";
import { partnerPageVisibility } from "@/lib/partner-page-state";
import { describeWithPostgres } from "../helpers/postgres-harness";

const check = (constraint: string) => ({ code: "23514", constraint });
const unique = (constraint: string) => ({ code: "23505", constraint });
const wrongEvent = { code: "23503", constraint: "PartnerPage_eventSponsorId_eventId_fkey" };

const insertPage =
  'INSERT INTO "PartnerPage" (id, "eventId", "eventSponsorId", slug, "legacySlug", "updatedAt") VALUES ($1, $2, $3, $4, $5, now())';

describeWithPostgres("partner page storage (#886)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = () => db.event.create({ data: {
      slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(),
    } });
    const [current, other] = await Promise.all([event(), event()]);
    const tier = (eventId: string) => db.sponsorTier.create({ data: {
      eventId, name: "Tier", price: 0, benefits: [], logoSize: "small",
    } });
    const [tierHere, tierThere] = await Promise.all([tier(current.id), tier(other.id)]);
    const sponsorship = (eventId: string, tierId: string, companyName: string) => db.eventSponsor.create({ data: {
      event: { connect: { id: eventId } },
      tier: { connect: { id: tierId } },
      sponsor: { create: { companyName, contactName: "Contact", contactEmail: "test@example.test" } },
    } });
    // Two partners deliberately share one name.
    const one = await sponsorship(current.id, tierHere.id, "River Guild");
    const two = await sponsorship(current.id, tierHere.id, "River Guild");
    const away = await sponsorship(other.id, tierThere.id, "River Guild");
    return { db, current, other, one, two, away };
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

  const page = (eventId: string, eventSponsorId: string, slug: string, legacySlug: string | null = null) =>
    [randomUUID(), eventId, eventSponsorId, slug, legacySlug];

  it("leaves existing sponsorships without a record and starts a new record as an unpublished draft", async () => {
    const { db, current, one, two } = await fixture();
    const before = await db.eventSponsor.findUniqueOrThrow({ where: { id: one.id } });
    expect(await db.partnerPage.count({ where: { eventId: current.id } })).toBe(0);
    expect(partnerPageVisibility(await db.partnerPage.findUnique({ where: { eventSponsorId: one.id } }))).toBe("legacy");

    await withSql(sql => sql.query(insertPage, page(current.id, one.id, "river-guild")));
    const created = await db.partnerPage.findUniqueOrThrow({ where: { eventSponsorId: one.id } });
    expect(created).toMatchObject({
      status: "DRAFT", revision: 1, draft: {}, published: null, publishedRevision: null, publishedAt: null,
      publishedBy: null, withdrawnAt: null, withdrawnBy: null, updatedBy: null, legacySlug: null,
    });
    expect(partnerPageVisibility(created)).toBe("draft");

    // The sponsorship row is untouched and the other partner still has no record.
    expect(await db.eventSponsor.findUniqueOrThrow({ where: { id: one.id } })).toEqual(before);
    expect(partnerPageVisibility(await db.partnerPage.findUnique({ where: { eventSponsorId: two.id } }))).toBe("legacy");
  }, 60_000);

  it("allows one record per sponsorship and removes it with the sponsorship", async () => {
    const { db, current, one } = await fixture();
    await withSql(async sql => {
      await sql.query(insertPage, page(current.id, one.id, "first"));
      await expect(sql.query(insertPage, page(current.id, one.id, "second")))
        .rejects.toMatchObject(unique("PartnerPage_eventSponsorId_key"));
    });
    expect(await db.partnerPage.count({ where: { eventSponsorId: one.id } })).toBe(1);
    await db.eventSponsor.delete({ where: { id: one.id } });
    expect(await db.partnerPage.count({ where: { eventSponsorId: one.id } })).toBe(0);
  }, 60_000);

  it("keeps slugs unique inside an event, independent of duplicate names and stable through a rename", async () => {
    const { db, current, other, one, two, away } = await fixture();
    await withSql(async sql => {
      await sql.query(insertPage, page(current.id, one.id, "river-guild", "river-guild"));
      // Same event: the second partner with the same name cannot take the slug or the original name path.
      await expect(sql.query(insertPage, page(current.id, two.id, "river-guild")))
        .rejects.toMatchObject(unique("PartnerPage_eventId_slug_key"));
      await expect(sql.query(insertPage, page(current.id, two.id, "river-guild-east", "river-guild")))
        .rejects.toMatchObject(unique("PartnerPage_eventId_legacySlug_key"));
      await sql.query(insertPage, page(current.id, two.id, "river-guild-east"));
      // Another event may reuse both values.
      await sql.query(insertPage, page(other.id, away.id, "river-guild", "river-guild"));
    });

    await db.sponsor.update({ where: { id: one.sponsorId }, data: { companyName: "Harbor Collective" } });
    expect(await db.partnerPage.findUniqueOrThrow({ where: { eventSponsorId: one.id } }))
      .toMatchObject({ slug: "river-guild", legacySlug: "river-guild" });
    // A record without an original name path does not block another one.
    expect(await db.partnerPage.count({ where: { eventId: current.id, legacySlug: null } })).toBe(1);
  }, 60_000);

  it("refuses ID-shaped and noncanonical slugs", async () => {
    const { current, one } = await fixture();
    await withSql(async sql => {
      const refused = [
        one.id, "c" + "a1".repeat(12), "cmabcdefghijklmnopqrstuvwx",
        "", " ", "River-Guild", "river guild", "river_guild", "-river", "river-", "river--guild",
        "caf\u00e9", "stra\u00dfe", "\u0131stanbul", "river\u00a0guild", "\uff52iver", "a".repeat(81),
      ];
      for (const slug of refused) {
        await expect(sql.query(insertPage, page(current.id, one.id, slug)), JSON.stringify(slug))
          .rejects.toMatchObject(check("PartnerPage_slug_format"));
        await expect(sql.query(insertPage, page(current.id, one.id, "valid", slug)), JSON.stringify(slug))
          .rejects.toMatchObject(check("PartnerPage_legacy_slug_format"));
      }
      // A short slug that merely starts with "c" and the longest allowed slug are fine.
      await sql.query(insertPage, page(current.id, one.id, "a".repeat(80), "c0ffee-club"));
    });
  }, 60_000);

  it("binds the record to its sponsorship's event", async () => {
    const { db, current, other, one, away } = await fixture();
    await withSql(async sql => {
      await expect(sql.query(insertPage, page(other.id, one.id, "wrong-event"))).rejects.toMatchObject(wrongEvent);
      await expect(sql.query(insertPage, page(current.id, away.id, "wrong-sponsor"))).rejects.toMatchObject(wrongEvent);
      await expect(sql.query(insertPage, page(current.id, randomUUID(), "no-sponsor"))).rejects.toMatchObject(wrongEvent);
      await sql.query(insertPage, page(current.id, one.id, "bound"));
      await expect(sql.query('UPDATE "PartnerPage" SET "eventId" = $1 WHERE "eventSponsorId" = $2', [other.id, one.id]))
        .rejects.toMatchObject(wrongEvent);
      await expect(sql.query('UPDATE "PartnerPage" SET "eventSponsorId" = $1 WHERE "eventSponsorId" = $2', [away.id, one.id]))
        .rejects.toMatchObject(wrongEvent);
      // The sponsorship cannot move to another event underneath its record.
      await expect(sql.query('UPDATE "EventSponsor" SET "eventId" = $1 WHERE id = $2', [other.id, one.id]))
        .rejects.toMatchObject({ constraint: "PartnerPage_eventSponsorId_eventId_fkey" });
    });
    expect(await db.partnerPage.findUniqueOrThrow({ where: { eventSponsorId: one.id } }))
      .toMatchObject({ eventId: current.id, slug: "bound" });
  }, 60_000);

  it("rejects every inconsistent publication state", async () => {
    const { current, one } = await fixture();
    await withSql(async sql => {
      await sql.query(insertPage, page(current.id, one.id, "states"));
      const set = (assignments: string) =>
        sql.query(`UPDATE "PartnerPage" SET ${assignments} WHERE "eventSponsorId" = $1`, [one.id]);
      const snapshot = `"published" = '{"name":"A"}', "publishedRevision" = 1, "publishedAt" = now()`;
      const publication = check("PartnerPage_publication");

      await expect(set(`status = 'PUBLISHED'`)).rejects.toMatchObject(publication);
      await expect(set(snapshot)).rejects.toMatchObject(publication);
      await expect(set(`status = 'PUBLISHED', "published" = '{}'`)).rejects.toMatchObject(publication);
      await expect(set(`status = 'PUBLISHED', "published" = '{}', "publishedRevision" = 1`)).rejects.toMatchObject(publication);
      await expect(set(`status = 'PUBLISHED', "publishedRevision" = 1, "publishedAt" = now()`)).rejects.toMatchObject(publication);
      await expect(set(`status = 'WITHDRAWN'`)).rejects.toMatchObject(publication);
      await expect(set(`"withdrawnAt" = now()`)).rejects.toMatchObject(publication);
      await expect(set(`status = 'PUBLISHED', ${snapshot}, "withdrawnAt" = now()`)).rejects.toMatchObject(publication);
      await expect(set(`status = 'WITHDRAWN', "withdrawnAt" = now(), "published" = '{}'`)).rejects.toMatchObject(publication);

      const revision = check("PartnerPage_revision");
      await expect(set(`revision = 0`)).rejects.toMatchObject(revision);
      await expect(set(`status = 'PUBLISHED', "published" = '{}', "publishedRevision" = 2, "publishedAt" = now()`))
        .rejects.toMatchObject(revision);
      await expect(set(`status = 'PUBLISHED', "published" = '{}', "publishedRevision" = 0, "publishedAt" = now()`))
        .rejects.toMatchObject(revision);

      const shape = check("PartnerPage_content_shape");
      for (const value of [`'[]'`, `'"text"'`, `'1'`, `'null'`]) {
        await expect(set(`draft = ${value}`), value).rejects.toMatchObject(shape);
        await expect(set(`status = 'PUBLISHED', "published" = ${value}, "publishedRevision" = 1, "publishedAt" = now()`), value)
          .rejects.toMatchObject(shape);
      }

      // Each valid state is accepted, including a withdrawal before any publication.
      await set(`status = 'WITHDRAWN', "withdrawnAt" = now()`);
      await set(`status = 'DRAFT', "withdrawnAt" = NULL`);
      await set(`status = 'PUBLISHED', ${snapshot}`);
      await set(`status = 'WITHDRAWN', "withdrawnAt" = now()`);
    });
  }, 60_000);

  it("leaves the published snapshot unchanged by a draft edit and lets one stale edit win", async () => {
    const { db, current, one } = await fixture();
    const first = { name: "River Guild", description: "Meetups", links: [{ label: "Site", url: "https://group.example.test" }] };
    const created = await db.partnerPage.create({ data: {
      eventId: current.id, eventSponsorId: one.id, slug: "river-guild", draft: first,
    } });
    const publishedAt = new Date("2026-12-25T12:00:00.000Z");
    await db.partnerPage.update({ where: { id: created.id }, data: {
      status: "PUBLISHED", published: first, publishedRevision: created.revision, publishedAt, publishedBy: "user_publisher",
    } });
    const live = await withSql(async sql =>
      (await sql.query('SELECT "published"::text AS body FROM "PartnerPage" WHERE id = $1', [created.id])).rows[0].body);

    // Two editors start from revision 1. Exactly one conditional write succeeds.
    const edit = (client: typeof db, name: string, editor: string) => client.partnerPage.updateMany({
      where: { id: created.id, revision: 1 },
      data: { draft: { ...first, name }, revision: { increment: 1 }, updatedBy: editor },
    });
    const rival = getDb().newClient();
    try {
      const results = await Promise.all([edit(db, "Harbor Collective", "user_a"), edit(rival, "Lake Circle", "user_b")]);
      expect(results.map(result => result.count).sort()).toEqual([0, 1]);
    } finally {
      await rival.$disconnect();
    }

    const after = await db.partnerPage.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.revision).toBe(2);
    expect((after.draft as { name: string }).name).not.toBe("River Guild");
    expect(after).toMatchObject({
      status: "PUBLISHED", published: first, publishedRevision: 1, publishedAt, publishedBy: "user_publisher", slug: "river-guild",
    });
    const liveAfter = await withSql(async sql =>
      (await sql.query('SELECT "published"::text AS body FROM "PartnerPage" WHERE id = $1', [created.id])).rows[0].body);
    expect(liveAfter).toBe(live);
    expect(partnerPageVisibility(after)).toBe("published");
  }, 60_000);

  it("keeps a withdrawn page on record so the legacy page cannot return", async () => {
    const { db, current, one, two } = await fixture();
    const body = { name: "River Guild" };
    const created = await db.partnerPage.create({ data: {
      eventId: current.id, eventSponsorId: one.id, slug: "river-guild", legacySlug: "river-guild", draft: body,
      status: "PUBLISHED", published: body, publishedRevision: 1, publishedAt: new Date(),
    } });
    await db.partnerPage.update({ where: { id: created.id }, data: {
      status: "WITHDRAWN", withdrawnAt: new Date(), withdrawnBy: "user_organizer",
    } });

    const withdrawn = await db.partnerPage.findUnique({ where: { eventSponsorId: one.id } });
    expect(withdrawn).not.toBeNull();
    expect(partnerPageVisibility(withdrawn)).toBe("withdrawn");
    expect(await db.partnerPage.count({ where: { eventId: current.id, status: "PUBLISHED" } })).toBe(0);

    await withSql(async sql => {
      // A second record cannot replace the withdrawn one, and its paths stay reserved.
      await expect(sql.query(insertPage, page(current.id, one.id, "river-guild-again")))
        .rejects.toMatchObject(unique("PartnerPage_eventSponsorId_key"));
      await expect(sql.query(insertPage, page(current.id, two.id, "river-guild")))
        .rejects.toMatchObject(unique("PartnerPage_eventId_slug_key"));
      await expect(sql.query(insertPage, page(current.id, two.id, "other", "river-guild")))
        .rejects.toMatchObject(unique("PartnerPage_eventId_legacySlug_key"));
      // Dropping the timestamp while still withdrawn is refused.
      await expect(sql.query('UPDATE "PartnerPage" SET "withdrawnAt" = NULL WHERE id = $1', [created.id]))
        .rejects.toMatchObject(check("PartnerPage_publication"));
    });
    // A rename of the company changes nothing about the withdrawn record.
    await db.sponsor.update({ where: { id: one.sponsorId }, data: { companyName: "Renamed" } });
    expect(partnerPageVisibility(await db.partnerPage.findUnique({ where: { eventSponsorId: one.id } }))).toBe("withdrawn");
  }, 60_000);
  it("stores a long legacy path in full under its SHA-256 key and refuses every malformed pair", async () => {
    const { current, other, one, two, away } = await fixture();
    const sha = (text: string) => createHash("sha256").update(text, "utf8").digest();
    const insertLong =
      'INSERT INTO "PartnerPage" (id, "eventId", "eventSponsorId", slug, "legacySlug", "legacyLongSlug", "legacyLongSlugKey", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7, now())';
    const long = (eventId: string, eventSponsorId: string, slug: string, text: string | null, key: Buffer | null, legacy: string | null = null) =>
      [randomUUID(), eventId, eventSponsorId, slug, legacy, text, key];
    const alias = check("PartnerPage_long_alias");
    const path81 = "r".repeat(81);
    const expansion = Array.from({ length: 200 }, () => "a").join("-");
    const huge = "segment-".repeat(625).slice(0, -1);
    expect(expansion).toHaveLength(399);
    expect(huge.length).toBeGreaterThanOrEqual(4999);

    await withSql(async sql => {
      const refused = async (text: string | null, key: Buffer | null, legacy: string | null = null) => {
        await expect(sql.query(insertLong, long(current.id, one.id, "one", text, key, legacy)))
          .rejects.toMatchObject(alias);
      };
      await refused(path81, sha(path81 + "x"));
      await refused(path81, sha(path81).subarray(0, 16));
      await refused(path81, null);
      await refused(null, sha(path81));
      await refused(path81, sha(path81), "short");
      const exactly80 = "r".repeat(80);
      await refused(exactly80, sha(exactly80));
      for (const bad of [path81.toUpperCase(), "r".repeat(40) + "--" + "r".repeat(40), "ı".repeat(81), "c" + "0".repeat(90), "-" + path81, path81 + "-"]) {
        await refused(bad, sha(bad));
      }
      // The short column and the canonical slug keep their 80-character limit.
      await expect(sql.query(insertPage, page(current.id, one.id, "one", path81)))
        .rejects.toMatchObject(check("PartnerPage_legacy_slug_format"));
      await expect(sql.query(insertPage, page(current.id, one.id, path81)))
        .rejects.toMatchObject(check("PartnerPage_slug_format"));

      for (const text of [path81, expansion, huge]) {
        await sql.query("BEGIN");
        await sql.query(insertLong, long(current.id, one.id, "one", text, sha(text)));
        // Look up by precomputed key, then compare the whole text.
        const hit = await sql.query(
          'SELECT "eventSponsorId", "legacyLongSlug" FROM "PartnerPage" WHERE "eventId" = $1 AND "legacyLongSlugKey" = $2',
          [current.id, sha(text)],
        );
        expect(hit.rows).toEqual([{ eventSponsorId: one.id, legacyLongSlug: text }]);
        const miss = await sql.query(
          'SELECT 1 FROM "PartnerPage" WHERE "eventId" = $1 AND "legacyLongSlugKey" = $2', [current.id, sha(text + "x")],
        );
        expect(miss.rowCount).toBe(0);
        await sql.query("ROLLBACK");
      }

      await sql.query(insertLong, long(current.id, one.id, "one", path81, sha(path81)));
      // Another partner in the event cannot take the same long path. Another event can.
      await expect(sql.query(insertLong, long(current.id, two.id, "two", path81, sha(path81))))
        .rejects.toMatchObject(unique("PartnerPage_eventId_legacyLongSlugKey_key"));
      await sql.query(insertLong, long(other.id, away.id, "away", path81, sha(path81)));
      // A path sharing the first 80 characters is a different path.
      const sibling = "r".repeat(80) + "s";
      await sql.query(insertLong, long(current.id, two.id, "two", sibling, sha(sibling)));
      // The key cannot be changed away from its text, and the text cannot be dropped alone.
      await expect(sql.query('UPDATE "PartnerPage" SET "legacyLongSlugKey" = $2 WHERE "eventSponsorId" = $1', [one.id, sha(sibling)]))
        .rejects.toMatchObject({ code: expect.stringMatching(/^(23514|23505)$/) });
      await expect(sql.query('UPDATE "PartnerPage" SET "legacyLongSlug" = NULL WHERE "eventSponsorId" = $1', [one.id]))
        .rejects.toMatchObject(alias);
      // Withdrawal keeps the reservation.
      await sql.query('UPDATE "PartnerPage" SET status = \'WITHDRAWN\', "withdrawnAt" = now() WHERE "eventSponsorId" = $1', [one.id]);
      await sql.query('DELETE FROM "PartnerPage" WHERE "eventSponsorId" = $1', [two.id]);
      await expect(sql.query(insertLong, long(current.id, two.id, "two", path81, sha(path81))))
        .rejects.toMatchObject(unique("PartnerPage_eventId_legacyLongSlugKey_key"));
    });
  }, 60_000);
});
