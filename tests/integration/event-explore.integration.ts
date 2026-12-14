/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import EventPage from "@/app/(public)/events/[eventSlug]/page";

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
const date = new Date("2099-06-01T12:00:00Z");
const sql: string[] = [];
const calls: Array<{ model: string; operation: string; args: unknown; rows: number }> = [];
async function render() {
  return renderToStaticMarkup(await EventPage({
    params: Promise.resolve({ eventSlug: "explore-gathering" }),
    searchParams: Promise.resolve({}),
  }));
}

describeWithPostgres("event Explore production composition (#726)", (getDb) => {
  beforeEach(async () => {
    const db = getDb().client;
    await db.organization.deleteMany();
    await db.event.deleteMany();
    await db.venue.deleteMany();
    state.client = db.$extends({ query: { $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const result = await query(args);
        calls.push({ model, operation, args, rows: Array.isArray(result) ? result.length : Number(Boolean(result)) });
        return result;
      },
    } } });
    calls.length = 0;
    sql.length = 0;
  });
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug: "explore-gathering", name: "Explore gathering", status: "PUBLISHED",
      visibility: "PUBLIC", scheduleStatus: "PUBLISHED", eventType: "CONFERENCE",
      startDate: date, endDate: new Date("2099-06-02T12:00:00Z"), timezone: "UTC",
      agentEnabled: false,
      venue: { create: { name: "Gathering Hall", address: "1 Example Way", city: "Example City", state: "EX", zip: "00000", country: "US" } },
    } });
    await db.session.create({ data: {
      eventId: event.id, title: "Public session", startTime: date,
      endTime: new Date("2099-06-01T13:00:00Z"), isPublished: true,
      speakerName: "Example Speaker", speakerTitle: "Owned title", speakerCompany: "Owned company",
    } });
    await db.faqItem.create({ data: { eventId: event.id, question: "Where do I arrive?", answer: "At the hall.", isPublished: true } });
    calls.length = 0;
    sql.length = 0;
    return { db, event };
  }
  it("renders a content-backed tour through the real default public page", async () => {
    await fixture();
    const html = await render();
    expect(html).toContain('id="explore-heading"');
    expect(html).toContain("Explore the event");
    expect(html).toContain('href="/events/explore-gathering/faq"');
  });
}, {
  runChild: createSetsidPostgresRunner(),
  createClient: (databaseUrl) => {
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }), log: [{ emit: "event", level: "query" }] });
    client.$on("query", (event) => sql.push(event.query));
    return client;
  },
});
