/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, it } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const check = (constraint: string) => ({ code: "23514", constraint });
const unique = (constraint: string) => ({ code: "23505", constraint });
const deliverableFk = { code: "23503", constraint: "CrmDeliverableRevision_deliverableId_eventId_eventSponsorI_fkey" };
const sponsorFk = { code: "23503", constraint: "CrmDeliverableRevision_eventSponsorId_eventId_fkey" };

const insertRevision =
  `INSERT INTO "CrmDeliverableRevision"
    (id, "deliverableId", "eventId", "eventSponsorId", revision, kind, payload, "submittedBy")
   VALUES ($1, $2, $3, $4, $5, $6::"CrmDeliverableSubmissionKind", $7::jsonb, $8)`;

describeWithPostgres("sponsor deliverable revision storage (#890)", getDb => {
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
    const one = await sponsorship(current.id, tierHere.id, "River Guild");
    const two = await sponsorship(current.id, tierHere.id, "Harbor Collective");
    const away = await sponsorship(other.id, tierThere.id, "River Guild");
    const deliverable = (eventId: string, eventSponsorId: string | null, name: string) => db.crmDeliverable.create({
      data: {
        eventId,
        eventSponsorId,
        subjectKind: "EVENT_SPONSOR",
        subjectId: eventSponsorId ?? "unscoped",
        name,
      },
    });
    const first = await deliverable(current.id, one.id, "Logo pack");
    const second = await deliverable(current.id, two.id, "Session abstract");
    const unscoped = await deliverable(current.id, null, "Legacy item");
    const foreign = await deliverable(other.id, away.id, "Away pack");
    return { db, current, other, one, two, away, first, second, unscoped, foreign };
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

  const row = (
    deliverableId: string,
    eventId: string,
    eventSponsorId: string,
    revision: number,
    kind: "MATERIALS" | "SESSION" | "DEMO",
    payload: unknown,
    submittedBy = "user_submitter",
  ) => [randomUUID(), deliverableId, eventId, eventSponsorId, revision, kind, JSON.stringify(payload), submittedBy];

  it("leaves existing deliverables without revisions", async () => {
    const { db, first, unscoped } = await fixture();
    const before = await db.crmDeliverable.findUniqueOrThrow({ where: { id: first.id } });
    expect(await db.crmDeliverableRevision.count({ where: { deliverableId: first.id } })).toBe(0);
    expect(await db.crmDeliverable.findUniqueOrThrow({ where: { id: first.id } })).toEqual(before);
    expect(await db.crmDeliverable.findUniqueOrThrow({ where: { id: unscoped.id } })).toMatchObject({
      eventSponsorId: null, name: "Legacy item",
    });
  }, 60_000);

  it("stores numbered materials, session and demo revisions and keeps prior versions", async () => {
    const { db, current, one, first } = await fixture();
    await withSql(async sql => {
      await sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", {
        title: "Logo pack", url: "https://cdn.example.test/logo.zip", notes: "Print and web",
      }));
      await sql.query(insertRevision, row(first.id, current.id, one.id, 2, "SESSION", {
        title: "Sponsored keynote", abstract: "A practical walkthrough", speakerName: "Ada Lovelace",
        speakerEmail: "ada@example.test", durationMinutes: 30,
      }));
      await sql.query(insertRevision, row(first.id, current.id, one.id, 3, "DEMO", {
        title: "Booth demo", description: "Live product tour", url: "https://demo.example.test",
        contactName: "Grace Hopper", contactEmail: "grace@example.test",
      }));
    });
    const stored = await db.crmDeliverableRevision.findMany({
      where: { deliverableId: first.id },
      orderBy: { revision: "asc" },
    });
    expect(stored.map(item => item.revision)).toEqual([1, 2, 3]);
    expect(stored.map(item => item.kind)).toEqual(["MATERIALS", "SESSION", "DEMO"]);
    expect(stored[0]?.payload).toMatchObject({ title: "Logo pack" });
    expect(stored[2]?.submittedBy).toBe("user_submitter");
  }, 60_000);

  it("rejects a duplicate revision number on the same deliverable and allows the same number on another", async () => {
    const { current, one, two, first, second } = await fixture();
    await withSql(async sql => {
      await sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", { title: "First" }));
      await expect(sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", { title: "Again" })))
        .rejects.toMatchObject(unique("CrmDeliverableRevision_deliverableId_revision_key"));
      await sql.query(insertRevision, row(second.id, current.id, two.id, 1, "MATERIALS", { title: "Other item" }));
      await expect(sql.query(insertRevision, row(first.id, current.id, one.id, 0, "MATERIALS", { title: "Zero" })))
        .rejects.toMatchObject(check("CrmDeliverableRevision_revision"));
    });
  }, 60_000);

  it("rejects mismatched event or sponsorship references", async () => {
    const { current, other, one, two, away, first, unscoped, foreign } = await fixture();
    await withSql(async sql => {
      await expect(sql.query(insertRevision, row(first.id, other.id, one.id, 1, "MATERIALS", { title: "Wrong event" })))
        .rejects.toMatchObject(deliverableFk);
      await expect(sql.query(insertRevision, row(first.id, current.id, two.id, 1, "MATERIALS", { title: "Wrong sponsor" })))
        .rejects.toMatchObject(deliverableFk);
      await expect(sql.query(insertRevision, row(first.id, current.id, away.id, 1, "MATERIALS", { title: "Away sponsor" })))
        .rejects.toMatchObject({ code: "23503" });
      await expect(sql.query(insertRevision, row(unscoped.id, current.id, one.id, 1, "MATERIALS", { title: "Unscoped" })))
        .rejects.toMatchObject(deliverableFk);
      await expect(sql.query(insertRevision, row(foreign.id, current.id, one.id, 1, "MATERIALS", { title: "Foreign item" })))
        .rejects.toMatchObject(deliverableFk);
      await sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", { title: "Bound" }));
      await expect(sql.query(
        'UPDATE "CrmDeliverableRevision" SET "eventSponsorId" = $1 WHERE "deliverableId" = $2',
        [two.id, first.id],
      )).rejects.toMatchObject(deliverableFk);
    });
  }, 60_000);

  it("refuses payloads that leave the allowed fields for each kind", async () => {
    const { current, one, first } = await fixture();
    await withSql(async sql => {
      const refused: Array<["MATERIALS" | "SESSION" | "DEMO", unknown]> = [
        ["MATERIALS", {}],
        ["MATERIALS", { title: "   " }],
        ["MATERIALS", { title: "Logo", speakerName: "Ada" }],
        ["MATERIALS", { title: "Logo", url: "http://cdn.example.test/logo.zip" }],
        ["SESSION", { title: "Talk", fileUrl: "https://cdn.example.test/slides.pdf" }],
        ["SESSION", { title: "Talk", durationMinutes: 0 }],
        ["SESSION", { title: "Talk", durationMinutes: 12.5 }],
        ["DEMO", { title: "Demo", notes: "not a demo field" }],
        ["DEMO", ["title"]],
      ];
      for (const [kind, payload] of refused) {
        await expect(
          sql.query(insertRevision, row(first.id, current.id, one.id, 1, kind, payload)),
          JSON.stringify({ kind, payload }),
        ).rejects.toMatchObject({ code: "23514" });
      }
      await expect(sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", { title: "Logo" }, "   ")))
        .rejects.toMatchObject(check("CrmDeliverableRevision_submitter"));
    });
  }, 60_000);

  it("cascades revisions when the deliverable or sponsorship is deleted and keeps other rows", async () => {
    const { db, current, one, two, first, second, unscoped } = await fixture();
    await withSql(async sql => {
      await sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", { title: "Keep history" }));
      await sql.query(insertRevision, row(second.id, current.id, two.id, 1, "MATERIALS", { title: "Other sponsor" }));
    });

    await db.crmDeliverable.delete({ where: { id: first.id } });
    expect(await db.crmDeliverableRevision.count({ where: { deliverableId: first.id } })).toBe(0);
    expect(await db.crmDeliverableRevision.count({ where: { deliverableId: second.id } })).toBe(1);

    const remaining = await db.crmDeliverable.findUniqueOrThrow({ where: { id: unscoped.id } });
    await db.eventSponsor.delete({ where: { id: two.id } });
    expect(await db.crmDeliverableRevision.count({ where: { eventSponsorId: two.id } })).toBe(0);
    expect(await db.crmDeliverable.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({
      eventSponsorId: null, name: "Session abstract",
    });
    expect(await db.crmDeliverable.findUniqueOrThrow({ where: { id: unscoped.id } })).toEqual(remaining);
  }, 60_000);

  it("deletes a sponsorship with raw SQL while a revision exists and still clears the deliverable", async () => {
    const { db, current, one, first } = await fixture();
    await withSql(async sql => {
      await sql.query(insertRevision, row(first.id, current.id, one.id, 1, "MATERIALS", { title: "Keep until parent delete" }));
      await sql.query('DELETE FROM "EventSponsor" WHERE id = $1', [one.id]);
    });
    expect(await db.crmDeliverableRevision.count({ where: { eventSponsorId: one.id } })).toBe(0);
    expect(await db.crmDeliverable.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
      eventSponsorId: null, name: "Logo pack",
    });
  }, 60_000);
});
