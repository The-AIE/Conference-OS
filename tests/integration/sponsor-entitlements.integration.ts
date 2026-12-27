/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { expect, it } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const approval = {
  approvedByUserId: "organizer", approvedAt: new Date("2026-12-01T12:00:00Z"), approvalReason: "Approved adjustment",
};
const fk = { code: "P2003" };

describeWithPostgres("sponsor entitlements (#874)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const tier = (eventId: string | null) => db.sponsorTier.create({ data: {
      eventId, name: "Tier", price: 0, logoSize: "small", benefits: [],
    } });
    const global = await tier(null);
    const company = await db.sponsor.create({ data: {
      companyName: "Example", contactName: "Contact", contactEmail: "contact@example.test",
    } });
    const create = async () => {
      const event = await db.event.create({ data: {
        slug: randomUUID(), name: "Synthetic", startDate: new Date(), endDate: new Date(),
      } });
      const eventId = event.id;
      const ticket = await db.ticketType.create({ data: {
        eventId, name: "Training", quantity: 5, price: 0, isComped: true,
      } });
      const question = await db.registrationQuestion.create({ data: {
        eventId, type: "SELECT", label: "Choose a workshop", options: ["East", "West"],
      } });
      const addOn = await db.sponsorAddOn.create({ data: { eventId, name: "Extra", price: 0 } });
      const deal = await db.eventSponsor.create({ data: { eventId, sponsorId: company.id, tierId: global.id } });
      return { eventId, ticket, question, addOn, deal, tier: await tier(eventId) };
    };
    return { db, global, a: await create(), b: await create() };
  }

  it("leaves existing events unconfigured and keeps ticket and report decisions independent", async () => {
    const { db, a, b } = await fixture();
    const eventId = a.eventId;
    expect(await db.sponsorEntitlementPolicy.findUnique({ where: { eventId } })).toBeNull();
    expect(await db.sponsorTicketRule.count({ where: { eventId } })).toBe(0);
    expect(await db.sponsorEntitlementPolicy.create({ data: { eventId } }))
      .toMatchObject({ ticketsConfigured: false, reportsConfigured: false });
    await db.sponsorEntitlementPolicy.update({ where: { eventId }, data: { ticketsConfigured: true } });
    const source = await db.sponsorEntitlementSource.create({ data: { eventId, tierId: a.tier.id } });
    expect(source.attendeeReportAllowed).toBeNull();
    await db.sponsorTicketAllowance.create({ data: { eventId, sourceId: source.id, ticketTypeId: a.ticket.id, quantity: 0 } });
    await db.sponsorEntitlementPolicy.update({ where: { eventId }, data: { reportsConfigured: true } });
    await db.sponsorEntitlementSource.update({ where: { id: source.id }, data: { attendeeReportAllowed: false } });
    const saved = await db.sponsorEntitlementPolicy.findUniqueOrThrow({
      where: { eventId }, include: { sources: { include: { allowances: true } } },
    });
    expect(saved.sources).toMatchObject([{ attendeeReportAllowed: false, allowances: [{ quantity: 0 }] }]);
    expect(await db.sponsorEntitlementPolicy.count({ where: { eventId: b.eventId } })).toBe(0);
    expect(await db.ticketType.findUnique({ where: { id: b.ticket.id } })).toEqual(b.ticket);
  });

  it("keeps classification, restriction and mandatory training choice separate", async () => {
    const { db, a, b } = await fixture();
    const key = { ticketTypeId: a.ticket.id, eventId: a.eventId };
    const rule = await db.sponsorTicketRule.create({ data: { ...key, restricted: true } });
    expect(rule).toMatchObject({ classification: null, requiredTrainingQuestionId: null });
    const where = { ticketTypeId_eventId: key };
    await db.sponsorTicketRule.update({ where, data: { classification: "CONFERENCE" } });
    await expect(db.sponsorTicketRule.update({ where, data: { requiredTrainingQuestionId: a.question.id } }))
      .rejects.toThrow(/SponsorTicketRule_training_check/);
    await db.sponsorTicketRule.update({ where, data: {
      classification: "TRAINING", requiredTrainingQuestionId: a.question.id,
    } });
    expect(await db.sponsorTicketRule.findUnique({ where })).toMatchObject({
      classification: "TRAINING", restricted: true, requiredTrainingQuestionId: a.question.id,
    });
    await expect(db.sponsorTicketRule.update({ where, data: { classification: null } }))
      .rejects.toThrow(/SponsorTicketRule_training_check/);
    await expect(db.sponsorTicketRule.update({ where, data: { requiredTrainingQuestionId: b.question.id } })).rejects.toMatchObject(fk);
    await expect(db.sponsorTicketRule.create({ data: { eventId: a.eventId, ticketTypeId: b.ticket.id } })).rejects.toMatchObject(fk);
    await expect(db.registrationQuestion.delete({ where: { id: a.question.id } })).rejects.toMatchObject(fk);
  });

  it("keeps source keys in foreign key order for Prisma introspection", async () => {
    // Prisma db pull infers singular inverses from uniqueness, then validates the exact key order.
    const keys = await getDb().client.$queryRaw<{ parent: string }[]>`
      SELECT parent.relname::text AS parent
      FROM pg_constraint fk
      JOIN pg_class parent ON parent.oid = fk.confrelid
      JOIN pg_index idx ON idx.indrelid = fk.conrelid
        AND idx.indisvalid AND idx.indisunique AND idx.indpred IS NULL
        AND ARRAY(SELECT unnest(idx.indkey)) = fk.conkey
      WHERE fk.conrelid = '"SponsorEntitlementSource"'::regclass
        AND fk.contype = 'f' AND cardinality(fk.conkey) = 2
    `;
    expect(keys.map(key => key.parent).sort()).toEqual(["EventSponsor", "SponsorAddOn", "SponsorTier"]);
  });

  it("scopes each source, including an approved exception for a sponsorship on a global tier", async () => {
    const { db, global, a, b } = await fixture();
    const eventId = a.eventId;
    await db.sponsorEntitlementPolicy.create({ data: { eventId, ticketsConfigured: true, reportsConfigured: true } });
    const sources = db.sponsorEntitlementSource;
    const add = (data: { tierId?: string; addOnId?: string; eventSponsorId?: string } & Partial<typeof approval>) =>
      sources.create({ data: { eventId, attendeeReportAllowed: true, ...data } });
    for (const data of [
      { tierId: b.tier.id }, { addOnId: b.addOn.id }, { eventSponsorId: b.deal.id, ...approval }, { tierId: global.id },
    ]) await expect(add(data)).rejects.toMatchObject(fk);
    for (const data of [
      {}, { tierId: a.tier.id, addOnId: a.addOn.id }, { tierId: a.tier.id, ...approval },
      { eventSponsorId: a.deal.id }, { eventSponsorId: a.deal.id, ...approval, approvedByUserId: " " },
      { eventSponsorId: a.deal.id, ...approval, approvalReason: "\t\n" },
      { eventSponsorId: a.deal.id, ...approval, approvedAt: undefined },
    ]) await expect(add(data)).rejects.toThrow(/SponsorEntitlementSource_.*_check/);
    for (const [quantity, data] of [
      [1, { tierId: a.tier.id }], [2, { addOnId: a.addOn.id }], [3, { eventSponsorId: a.deal.id, ...approval }],
    ] as const) {
      const source = await add(data);
      expect(source).toMatchObject({ ...data, attendeeReportAllowed: true });
      await expect(add(data)).rejects.toMatchObject({ code: "P2002" });
      await db.sponsorTicketAllowance.create({ data: { sourceId: source.id, eventId, ticketTypeId: a.ticket.id, quantity } });
    }
    const select = { entitlementSource: true } as const;
    expect((await db.sponsorTier.findUniqueOrThrow({ where: { id: global.id }, select })).entitlementSource).toBeNull();
    expect((await db.sponsorTier.findUniqueOrThrow({ where: { id: a.tier.id }, select })).entitlementSource)
      .toMatchObject({ eventId, tierId: a.tier.id });
    expect((await db.sponsorAddOn.findUniqueOrThrow({ where: { id: a.addOn.id }, select })).entitlementSource)
      .toMatchObject({ eventId, addOnId: a.addOn.id });
    expect((await db.eventSponsor.findUniqueOrThrow({ where: { id: a.deal.id }, select })).entitlementSource)
      .toMatchObject({ eventId, eventSponsorId: a.deal.id });
    expect(await db.sponsorTicketAllowance.count({ where: { eventId } })).toBe(3);
    await expect(db.eventSponsor.delete({ where: { id: a.deal.id } })).rejects.toMatchObject(fk);
    await expect(db.sponsorAddOn.delete({ where: { id: a.addOn.id } })).rejects.toMatchObject(fk);
    await expect(db.sponsorTier.update({ where: { id: a.tier.id }, data: { eventId: b.eventId } })).rejects.toMatchObject(fk);
    await expect(db.sponsorEntitlementPolicy.delete({ where: { eventId } })).rejects.toMatchObject(fk);
    await db.sponsorTicketRule.create({ data: {
      eventId, ticketTypeId: a.ticket.id, classification: "TRAINING", requiredTrainingQuestionId: a.question.id,
    } });
    await db.event.delete({ where: { id: eventId } });
    expect(await db.sponsorTicketRule.count({ where: { eventId } })).toBe(0);
    expect(await sources.count({ where: { eventId } })).toBe(0);
    expect(await db.sponsorTicketAllowance.count({ where: { eventId } })).toBe(0);
  });

  it("prevents crossed and duplicate allowances and retains explicit policy after the last source is removed", async () => {
    const { db, a, b } = await fixture();
    const eventId = a.eventId;
    const policy = db.sponsorEntitlementPolicy;
    const create = () => db.sponsorEntitlementSource.create({ data: { eventId, tierId: a.tier.id } });
    await expect(create()).rejects.toMatchObject(fk);
    await policy.create({ data: { eventId, ticketsConfigured: true, reportsConfigured: true } });
    const source = await create();
    const ticketTypeId = a.ticket.id;
    const allowance = { sourceId: source.id, ticketTypeId, eventId, quantity: 1 };
    const add = (data: typeof allowance) => db.sponsorTicketAllowance.create({ data });
    await expect(add({ ...allowance, quantity: -1 })).rejects.toThrow(/SponsorTicketAllowance_quantity_check/);
    await expect(add({ ...allowance, ticketTypeId: b.ticket.id })).rejects.toMatchObject(fk);
    await expect(add({ ...allowance, eventId: b.eventId, ticketTypeId: b.ticket.id })).rejects.toMatchObject(fk);
    const results = await Promise.allSettled([add(allowance), add(allowance)]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "P2002" } });
    await db.sponsorEntitlementSource.delete({ where: { id: source.id } });
    expect(await db.sponsorTicketAllowance.count({ where: { eventId } })).toBe(0);
    expect(await policy.findUnique({ where: { eventId } })).toMatchObject({ ticketsConfigured: true, reportsConfigured: true });
  });

  it("removes ticket-specific grants and rules without changing other tickets or report decisions", async () => {
    const { db, a } = await fixture();
    const eventId = a.eventId;
    await db.sponsorEntitlementPolicy.create({ data: { eventId, ticketsConfigured: true, reportsConfigured: true } });
    const source = await db.sponsorEntitlementSource.create({ data: { eventId, addOnId: a.addOn.id, attendeeReportAllowed: false } });
    const other = await db.ticketType.create({ data: { eventId, name: "Other", quantity: 4, price: 0 } });
    await db.sponsorTicketRule.create({ data: { eventId, ticketTypeId: a.ticket.id, restricted: true } });
    await db.sponsorTicketAllowance.createMany({ data: [a.ticket, other].map(ticket => ({
      sourceId: source.id, eventId, ticketTypeId: ticket.id, quantity: 1,
    })) });
    await db.ticketType.delete({ where: { id: a.ticket.id } });
    expect(await db.sponsorTicketRule.count({ where: { eventId } })).toBe(0);
    expect(await db.sponsorEntitlementSource.findUnique({ where: { id: source.id }, include: { allowances: true } }))
      .toMatchObject({ attendeeReportAllowed: false, allowances: [{ ticketTypeId: other.id, quantity: 1 }] });
  });

  it("preflights the exact existing parent keys and refuses a wrong-column collision", async () => {
    const sql = new pg.Client({ connectionString: getDb().databaseUrl });
    await sql.connect();
    try {
      const check = readFileSync("docs/release-architecture/sponsor-entitlements-preflight.sql", "utf8");
      await sql.query("BEGIN");
      await sql.query('DROP TABLE "SponsorTicketAllowance", "SponsorEntitlementSource", "SponsorEntitlementPolicy", "SponsorTicketRule"');
      await sql.query('DROP TYPE "SponsorTicketClass"');
      const rows = async () => (await sql.query(check)).rows;
      expect(await rows()).toHaveLength(5);
      for (const row of await rows()) expect(row).toMatchObject({ index_state: "reuse", ready: true });
      // #881, #886 and #890 also reference this key. Detach their FKs only for the missing
      // and wrong-column cases below. ROLLBACK restores those FKs and the original index.
      await sql.query('ALTER TABLE "CommunityPartnerApplication" DROP CONSTRAINT "CommunityPartnerApplication_eventSponsorId_eventId_fkey"');
      await sql.query('ALTER TABLE "PartnerPage" DROP CONSTRAINT "PartnerPage_eventSponsorId_eventId_fkey"');
      await sql.query('ALTER TABLE "CrmDeliverableRevision" DROP CONSTRAINT "CrmDeliverableRevision_eventSponsorId_eventId_fkey"');
      await sql.query('DROP INDEX "EventSponsor_id_eventId_key"');
      expect(await rows()).toContainEqual(expect.objectContaining({ index_state: "absent", ready: true }));
      await sql.query('CREATE UNIQUE INDEX "EventSponsor_id_eventId_key" ON "EventSponsor" (id, "tierId")');
      expect(await rows()).toContainEqual(expect.objectContaining({ index_state: "incompatible", ready: false }));
    } finally {
      await sql.query("ROLLBACK");
      await sql.end();
    }
  });
});
