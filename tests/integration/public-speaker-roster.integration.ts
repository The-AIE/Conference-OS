/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { renderToStaticMarkup } from "react-dom/server";
import { describeWithPostgres, createSetsidPostgresRunner } from "../helpers/postgres-harness";
import { loadEventFeaturedSpeakers } from "@/lib/public-preview-queries";
import { strictSpeakerNameKey } from "@/lib/speaker-display";
import { directorySpeakerIdentities } from "@/lib/public-speaker-people";
import { loadEventExplore } from "@/lib/event-explore";
import SpeakersPage from "@/app/(public)/events/[eventSlug]/speakers/page";
import { findPublicEventSpeaker } from "@/lib/public-speaker-session";

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
const sql: string[] = [];
const reads: Array<{ operation: string; rows: number }> = [];
const start = new Date("2099-06-01T10:00:00Z");
const end = new Date("2099-06-01T11:00:00Z");

describeWithPostgres("bounded public speaker roster production contract (#726)", (getDb) => {
  beforeEach(async () => {
    await getDb().client.event.deleteMany();
    await getDb().client.userProfile.deleteMany();
    state.client = getDb().client.$extends({ query: {
      async $allOperations({ operation, args, query }) {
        const result = await query(args);
        reads.push({ operation, rows: Array.isArray(result) ? result.length : Number(Boolean(result)) });
        return result;
      },
    } });
    reads.length = 0;
    sql.length = 0;
  });
  async function fixture(slug = "bounded-roster") {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug, name: "Roster gathering", status: "PUBLISHED", visibility: "PUBLIC",
      scheduleStatus: "PUBLISHED", startDate: start, endDate: end,
    } });
    return { db, event, input: { eventId: event.id, scheduleStatus: event.scheduleStatus } };
  }
  function session(eventId: string, speakerName: string | null, extra: Partial<Prisma.SessionCreateManyInput> = {}) {
    return { eventId, title: "Public talk", speakerName, startTime: start, endTime: end, isPublished: true, ...extra };
  }
  async function preview(input: Parameters<typeof loadEventFeaturedSpeakers>[0]) {
    reads.length = 0;
    sql.length = 0;
    return loadEventFeaturedSpeakers(input);
  }

  it("bounds distinct usable identities in PostgreSQL before transfer across 2,100 duplicate and unrelated rows", async () => {
    const { db, event, input } = await fixture();
    const other = await fixture("other-roster");
    await db.session.createMany({ data: Array.from({ length: 2100 }, (_, i) =>
      session(i < 2000 ? event.id : other.event.id, i % 2 ? "José" : " josé ", { id: `duplicate-${String(i).padStart(4, "0")}` }),
    ) });
    const names = ["Ada", "Bea", "Cleo", "Dora", "Eve", "Renée", "Renee", "Zed"];
    await db.session.createMany({ data: names.map((name, i) => session(event.id, name, { id: `person-${i}` })) });
    await db.session.createMany({ data: [null, " \t\n", "---", "☃"].map((name, i) => session(event.id, name, { id: `empty-${i}` })) });
    const people = await preview(input);
    expect(people).toHaveLength(8);
    expect(people.map((person) => person.name)).toEqual(["José", ...names.slice(0, 7)]);
    expect(new Set(people.map((person) => strictSpeakerNameKey(person.name))).size).toBe(8);
    expect(strictSpeakerNameKey("José")).toBe(strictSpeakerNameKey("josé"));
    expect(strictSpeakerNameKey("Renée")).not.toBe(strictSpeakerNameKey("Renee"));
    expect(reads).toEqual([{ operation: "$queryRaw", rows: 8 }]);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain("DISTINCT ON");
    expect(sql[0]).toMatch(/LIMIT \$\d+/);
    expect(Buffer.byteLength(sql[0]!)).toBeLessThan(4000);
    expect(await preview(input)).toEqual(people);
  });

  it.each([
    { isPublished: false }, { sessionType: "BREAK" as const },
    { sessionType: "LUNCH" as const }, { sessionType: "NETWORKING" as const },
    { startTime: new Date("2099-06-01T09:59:59Z") },
    { endTime: new Date("2099-06-01T11:00:01Z") },
    { endTime: start }, { endTime: new Date("2099-06-01T09:00:00Z") },
    { speakerName: " \t\n" }, { speakerName: null }, { speakerName: "---" },
  ])("rejects ineligible source %j at every public speaker entrypoint", async (extra) => {
    const { db, event, input } = await fixture();
    const row = await db.session.create({ data: session(event.id, "Hidden Person", extra) });
    expect(await preview(input)).toEqual([]);
    const cards = await loadEventExplore({ event: { ...event, venue: { name: "Hall", address: "Road" } },
      ticketCta: { kind: "native", href: "/register", external: false }, showTickets: true });
    expect(cards.some((card) => card.key === "speakers")).toBe(false);
    expect(await findPublicEventSpeaker(event.slug, "hidden-person")).toBeNull();
    expect(await findPublicEventSpeaker(event.slug, row.id)).toBeNull();
    const html = renderToStaticMarkup(await SpeakersPage({ params: Promise.resolve({ eventSlug: event.slug }) }));
    expect(html).not.toContain("Hidden Person");
    expect(html).not.toContain("Public talk");
  });

  it.each([{ status: "DRAFT" as const }, { status: "CANCELLED" as const }, { visibility: "PRIVATE" as const }, { scheduleStatus: "DRAFT" as const }])(
    "checks persisted event publication even when the caller supplies a published schedule: %j", async (data) => {
      const { db, event, input } = await fixture();
      await db.session.create({ data: session(event.id, "Hidden Person") });
      await db.event.update({ where: { id: event.id }, data });
      expect(await preview(input)).toEqual([]);
      expect(await findPublicEventSpeaker(event.slug, "hidden-person")).toBeNull();
    },
  );

  it("uses owned trimmed snapshots before CFP fallbacks and keeps linked-only panel people reachable", async () => {
    const { db, event, input } = await fixture();
    const first = await db.session.create({ data: session(event.id, "Ada Lovelace", {
      speakerTitle: " Owned title ", speakerCompany: " Owned company ", speakerPhoto: " https://example.org/owned.jpg ",
    }) });
    await db.cfpSubmission.create({ data: {
      eventId: event.id, sessionId: first.id, firstName: "Ada", lastName: "Lovelace", email: "test@example.invalid",
      bio: "Private CFP bio", talkTitle: "Proposal", talkAbstract: "Private abstract", talkFormat: "SESSION", talkLevel: "BEGINNER",
      jobTitle: "CFP title", organization: "CFP company",
    } });
    await db.session.create({ data: { ...session(event.id, null), speakers: { create: {
      name: " Grace Hopper ", title: " Panel title ", company: " Panel company ", imageUrl: " https://example.org/panel.jpg ",
    } } } });
    const people = await preview(input);
    expect(people).toEqual([
      { name: "Ada Lovelace", title: "Owned title", company: "Owned company", photo: "https://example.org/owned.jpg" },
      { name: "Grace Hopper", title: "Panel title", company: "Panel company", photo: "https://example.org/panel.jpg" },
    ]);
    const source = await db.session.findUniqueOrThrow({ where: { id: first.id }, include: { cfpSubmission: true } });
    expect(directorySpeakerIdentities(source)[0]).toMatchObject({ jobTitle: people[0].title, organization: people[0].company, photo: people[0].photo });
    const profile = await findPublicEventSpeaker(event.slug, "grace-hopper");
    expect(profile?.speakerName).toBe("Grace Hopper");
    expect(profile?.display).toMatchObject({ jobTitle: "Panel title", company: "Panel company" });
    const html = renderToStaticMarkup(await SpeakersPage({ params: Promise.resolve({ eventSlug: event.slug }) }));
    expect(html).toContain("Owned title");
    expect(html).toContain("Grace Hopper");
    expect(html).not.toContain("Private CFP");
    await db.session.update({ where: { id: first.id }, data: { speakerTitle: " \t", speakerCompany: " " } });
    expect((await preview(input))[0]).toMatchObject({ title: "CFP title", company: "CFP company" });
    const other = await fixture("other-owner");
    await db.cfpSubmission.updateMany({ data: { eventId: other.event.id } });
    expect((await preview(input))[0]).toMatchObject({ title: null, company: null });
  });
}, { runChild: createSetsidPostgresRunner(), createClient: (databaseUrl) => {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }), log: [{ emit: "event", level: "query" }] });
  client.$on("query", (event) => sql.push(event.query));
  return client;
} });
