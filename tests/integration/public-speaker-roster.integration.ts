/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { renderToStaticMarkup } from "react-dom/server";
import { describeWithPostgres, createSetsidPostgresRunner } from "../helpers/postgres-harness";
import { loadEventFeaturedSpeakers } from "@/lib/public-preview-queries";
import { publicSpeakerNameKey, SPEAKER_KEY_UPPER, SPEAKER_KEY_LOWER, SPEAKER_WHITESPACE } from "@/lib/speaker-display";
import { directorySpeakerIdentities } from "@/lib/public-speaker-people";
import { loadEventExplore } from "@/lib/event-explore";
import SpeakersPage from "@/app/(public)/events/[eventSlug]/speakers/page";
import { findPublicEventSpeaker } from "@/lib/public-speaker-session";
import { SpeakersSection } from "@/app/(public)/events/[eventSlug]/components/landing-sections/speakers";
import type { EventLandingSectionsProps } from "@/app/(public)/events/[eventSlug]/components/landing-sections/_shared";

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
const sql: string[] = [];
const argumentsSize: Array<{ count: number; bytes: number; limit: unknown }> = [];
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
    argumentsSize.length = 0;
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
    argumentsSize.length = 0;
    return loadEventFeaturedSpeakers(input);
  }

  it("bounds distinct usable identities in PostgreSQL before transfer across 2,100 duplicate and unrelated rows", async () => {
    const { db, event, input } = await fixture();
    const other = await fixture("other-roster");
    await db.session.createMany({ data: Array.from({ length: 2100 }, (_, i) =>
      session(i < 2000 ? event.id : other.event.id, i % 2 ? " josé " : "José", { id: `duplicate-${String(i).padStart(4, "0")}` }),
    ) });
    await db.session.create({ data: session(other.event.id, "Foreign Person", { id: "!foreign" }) });
    const names = ["Ada", "Bea", "Cleo", "Dora", "Eve", "Renée", "Renee", "Zed"];
    await db.session.createMany({ data: names.map((name, i) => session(event.id, name, { id: `person-${i}` })) });
    await db.session.createMany({ data: [null, " \t\n", "---", "☃"].map((name, i) => session(event.id, name, { id: `empty-${i}` })) });
    const people = await preview(input);
    expect(people).toHaveLength(8);
    expect(people.map((person) => person.name)).toEqual(["José", ...names.slice(0, 7)]);
    expect(new Set(people.map((person) => publicSpeakerNameKey(person.name))).size).toBe(8);
    expect(publicSpeakerNameKey("José")).toBe(publicSpeakerNameKey("josé"));
    expect(publicSpeakerNameKey("Renée")).not.toBe(publicSpeakerNameKey("Renee"));
    expect(reads).toEqual([{ operation: "$queryRaw", rows: 8 }]);
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain("DISTINCT ON");
    expect(sql[0]).toMatch(/LIMIT \$\d+/);
    expect(Buffer.byteLength(sql[0]!)).toBeLessThan(4000);
    expect(argumentsSize).toEqual([{ count: 6, bytes: expect.any(Number), limit: 8 }]);
    expect(argumentsSize[0].bytes).toBeLessThan(600);
    expect(await preview(input)).toEqual(people);
    const html = renderToStaticMarkup(SpeakersSection({ eventSlug: event.slug, featuredSpeakers: people } as EventLandingSectionsProps));
    expect(html).toContain('href="/events/bounded-roster/speakers/jos"');
    expect(html).toContain('href="/events/bounded-roster/speakers/ren-e"');
    expect(html).toContain('href="/events/bounded-roster/speakers/renee"');
    expect(html).toContain('See all speakers');
    await mkdir(".audit", { recursive: true });
    await writeFile(".audit/roster-preview.html", html);
    await writeFile(".audit/roster-query-evidence.json", JSON.stringify({
      queryCount: sql.length, rows: reads[0].rows, statementBytes: Buffer.byteLength(sql[0]!),
      arguments: argumentsSize[0], sourceRows: 2100 + 1 + names.length + 4,
    }, null, 2));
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
    expect(SpeakersSection({ eventSlug: event.slug, featuredSpeakers: await preview(input) } as EventLandingSectionsProps)).toBeNull();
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

  it("keeps repeated-appearance fields consistent", async () => {
    const { db, event, input } = await fixture();
    await db.session.createMany({ data: [
      session(event.id, "Ada Lovelace", { id: "first" }),
      session(event.id, "Ada Lovelace", { id: "later", speakerTitle: "Later snapshot title", speakerCompany: "Later company" }),
    ] });
    const people = await preview(input);
    expect(people).toEqual([{ name: "Ada Lovelace", title: "Later snapshot title", company: "Later company", photo: null }]);
    expect(reads).toEqual([{ operation: "$queryRaw", rows: 1 }]);
    expect((await findPublicEventSpeaker(event.slug, "ada-lovelace"))?.display).toMatchObject({ jobTitle: people[0].title, company: people[0].company });
    const html = renderToStaticMarkup(await SpeakersPage({ params: Promise.resolve({ eventSlug: event.slug }) }));
    expect(html).toContain("Later snapshot title");
    expect(html).toContain("Later company");
    expect((await findPublicEventSpeaker(event.slug, "later"))?.display.jobTitle).toBe("Later snapshot title");
  });

  it("preserves distinct non-ASCII pairs and ignores duplicate panel links after the first owned row", async () => {
    const { db, event, input } = await fixture();
    await db.userProfile.create({ data: { clerkUserId: "panel-owner", jobTitle: "Owned fallback" } });
    await db.session.create({ data: { ...session(event.id, null), speakers: { create: [
      { name: "Łukasz", displayOrder: 0, clerkUserId: "panel-owner" },
      { name: "Łukasz", displayOrder: 1, clerkUserId: "duplicate-link" },
      { name: "Renéè", displayOrder: 2 },
    ] } } });
    expect(publicSpeakerNameKey("Łukasz")).not.toBe(publicSpeakerNameKey("Renéè"));
    const people = await preview(input);
    expect(people).toEqual([
      { name: "Łukasz", title: "Owned fallback", company: null, photo: null },
      { name: "Renéè", title: null, company: null, photo: null },
    ]);
    expect(reads).toEqual([{ operation: "$queryRaw", rows: 2 }]);
    expect((await findPublicEventSpeaker(event.slug, "ukasz"))?.display.jobTitle).toBe("Owned fallback");
  });

  it("matches every shared case pair and whitespace character through the production database bound", async () => {
    const { db, event, input } = await fixture();
    for (let offset = 0; offset < SPEAKER_KEY_UPPER.length; offset += 4) {
      await db.session.deleteMany();
      const names = [...SPEAKER_KEY_UPPER.slice(offset, offset + 4)].flatMap((upper, i) => [
        `Person ${upper}`, ` Person\t${SPEAKER_KEY_LOWER[offset + i]} `,
      ]);
      await db.session.createMany({ data: names.map((name, i) => session(event.id, name, { id: `case-${i}` })) });
      const actual = await preview(input);
      expect(actual.map((person) => publicSpeakerNameKey(person.name))).toEqual([...new Set(names.map(publicSpeakerNameKey))]);
    }
    await db.session.deleteMany();
    const names = [...SPEAKER_WHITESPACE].map((space) => `${space}Ada${space}Lovelace${space}`);
    await db.session.createMany({ data: names.map((name, i) => session(event.id, name, { id: `space-${i}` })) });
    expect(await preview(input)).toHaveLength(1);
  });

  it("uses a linked account only as a field fallback and rejects CFP material owned by another person", async () => {
    const { db, event, input } = await fixture();
    await db.userProfile.create({ data: { clerkUserId: "fixture-account", jobTitle: "Profile title", workplace: "Profile company",
      avatarUrl: "https://example.org/profile.jpg", bio: "Private profile bio", city: "Private city" } });
    const row = await db.session.create({ data: session(event.id, "Ada Lovelace", { speakerClerkUserId: "fixture-account",
      speakerTitle: "Snapshot title", speakerCompany: "Snapshot company", speakerPhoto: "https://example.org/snapshot.jpg" }) });
    await db.cfpSubmission.create({ data: { eventId: event.id, sessionId: row.id, firstName: "Different", lastName: "Person",
      email: "test@example.invalid", bio: "Private CFP", talkTitle: "Proposal", talkAbstract: "Abstract", talkFormat: "SESSION", talkLevel: "BEGINNER",
      jobTitle: "Wrong title", organization: "Wrong company" } });
    expect(await preview(input)).toEqual([{ name: "Ada Lovelace", title: "Snapshot title", company: "Snapshot company", photo: "https://example.org/snapshot.jpg" }]);
    await db.session.update({ where: { id: row.id }, data: { speakerTitle: "\t", speakerCompany: " ", speakerPhoto: "\n" } });
    expect(await preview(input)).toEqual([{ name: "Ada Lovelace", title: "Profile title", company: "Profile company", photo: "https://example.org/profile.jpg" }]);
    await db.userProfile.create({ data: { clerkUserId: "different-account", jobTitle: "Different title", workplace: "Different company" } });
    await db.session.create({ data: session(event.id, "ADA LOVELACE", { speakerClerkUserId: "different-account" }) });
    expect(await preview(input)).toEqual([{ name: "Ada Lovelace", title: null, company: null, photo: null }]);
  });

  it("bounds a 2,000-row panel and never borrows a different person's flat or CFP fields", async () => {
    const { db, event, input } = await fixture();
    const panel = await db.session.create({ data: session(event.id, "Different Person", {
      speakerTitle: "Wrong title", speakerCompany: "Wrong company", speakerPhoto: "https://example.org/wrong.jpg",
    }) });
    await db.sessionSpeaker.createMany({ data: Array.from({ length: 2000 }, (_, i) => ({
      id: `panel-${String(i).padStart(4, "0")}`, sessionId: panel.id, name: i % 2 ? " José " : "josé", displayOrder: i,
    })) });
    await db.sessionSpeaker.createMany({ data: Array.from({ length: 8 }, (_, i) => ({
      id: `tail-${i}`, sessionId: panel.id, name: `Person ${i}`, displayOrder: 2000 + i,
    })) });
    expect(await preview(input)).toEqual(["josé", ...Array.from({ length: 7 }, (_, i) => `Person ${i}`)].map((name) => ({
      name, title: null, company: null, photo: null,
    })));
    expect(reads).toEqual([{ operation: "$queryRaw", rows: 8 }]);
    expect(sql).toHaveLength(1);
  });
  it("shares combined-label snapshots only when no named panel member owns the flat fields", async () => {
    const { db, event, input } = await fixture();
    const row = await db.session.create({ data: { ...session(event.id, "Ada & Grace", { speakerTitle: "Shared title" }),
      speakers: { create: [{ name: "Ada" }, { name: "Grace" }] } } });
    expect((await preview(input)).map((person) => person.title)).toEqual(["Shared title", "Shared title"]);
    await db.session.update({ where: { id: row.id }, data: { speakerName: "Hopper, Grace" } });
    await db.sessionSpeaker.updateMany({ where: { name: "Grace" }, data: { name: "Hopper, Grace" } });
    const people = await preview(input);
    expect(people.find((person) => person.name === "Ada")?.title).toBeNull();
    expect(people.find((person) => person.name === "Hopper, Grace")?.title).toBe("Shared title");
    await db.session.update({ where: { id: row.id }, data: { speakerName: null } });
    expect((await preview(input)).map((person) => person.title)).toEqual(["Shared title", "Shared title"]);
  });

}, { runChild: createSetsidPostgresRunner(), createClient: (databaseUrl) => {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }), log: [{ emit: "event", level: "query" }] });
  client.$on("query", (event) => {
    sql.push(event.query);
    const args: unknown[] = JSON.parse(event.params);
    argumentsSize.push({ count: args.length, bytes: Buffer.byteLength(event.params), limit: args.at(-1) });
  });
  return client;
} });
