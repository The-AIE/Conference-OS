/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { PrismaClient, Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { renderToStaticMarkup } from "react-dom/server";
import { describeWithPostgres, createSetsidPostgresRunner } from "../helpers/postgres-harness";
import { loadEventFeaturedSpeakers } from "@/lib/public-preview-queries";
import { publicSpeakerNameKey, SPEAKER_KEY_UPPER, SPEAKER_KEY_LOWER, SPEAKER_WHITESPACE } from "@/lib/speaker-display";
import { speakerPeerQuery } from "@/lib/public-speaker-sql";
import { publicSpeakerPeerFake } from '../helpers/public-speaker-peer-fake';
import { orderedSpeakerRows, directorySpeakerIdentities } from "@/lib/public-speaker-people";
import { loadEventExplore } from "@/lib/event-explore";
import ProfilePage, { generateMetadata } from "@/app/(public)/events/[eventSlug]/speakers/[speakerId]/page";
import SpeakersPage from "@/app/(public)/events/[eventSlug]/speakers/page";
import { findPublicEventSpeaker } from "@/lib/public-speaker-session";
import { SpeakersSection } from "@/app/(public)/events/[eventSlug]/components/landing-sections/speakers";
import type { EventLandingSectionsProps } from "@/app/(public)/events/[eventSlug]/components/landing-sections/_shared";

import type * as EventPermission from "@/lib/event-permission";
import type * as McpShared from "@/lib/mcp-tools/_shared";
import { updateSession as organizerSave } from "@/app/(admin)/organizer/events/[slug]/schedule/actions";
import { updateSession as mcpSave } from "@/lib/mcp-tools/handlers/sessions";
import { updateSpeaker as mcpSpeakerSave } from "@/lib/mcp-tools/handlers/speakers";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/event-permission", async (original) => ({
  ...await original<typeof EventPermission>(), requireEventPermission: vi.fn(),
}));
vi.mock("@/lib/mcp-tools/_shared", async (original) => ({
  ...await original<typeof McpShared>(), audit: vi.fn(),
}));

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/public-speaker-people", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/public-speaker-people")>();
  return { ...actual, PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES: [...actual.PUBLIC_SPEAKER_EXCLUDED_SESSION_TYPES, "KEYNOTE"] };
});
const sql: string[] = [];
let peerReadLimit = Infinity;
let peerReadCount = 0;
const peerArguments: unknown[][] = [];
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
        if (operation === "$queryRaw" && ++peerReadCount > peerReadLimit) throw new Error("Peer pagination did not terminate");
        const result = await query(args);
        reads.push({ operation, rows: Array.isArray(result) ? result.length : Number(Boolean(result)) });
        return result;
      },
    } });
    peerReadCount = 0; peerReadLimit = Infinity; peerArguments.length = 0;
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

  const doors = ["organizer", "mcp-session", "mcp-speaker"] as const;
  async function save(door: typeof doors[number], eventId: string, sessionId: string, patch: Record<string, string | null | undefined>) {
    if (door === "organizer") return organizerSave(eventId, sessionId, patch);
    const ctx = { keyId: "fixture-key", eventId, scopes: ["mcp"], role: "speaker_admin" as const };
    return (door === "mcp-session" ? mcpSave : mcpSpeakerSave)({ sessionId, ...patch }, ctx);
  }
  async function importedLineup() {
    const { db, event } = await fixture();
    const row = await db.session.create({ data: { ...session(event.id, "Ada", { id: "imported", speakerClerkUserId: "ada-owner" }),
      speakers: { create: [{ id: "grace", name: "Grace", displayOrder: 0, title: "Admiral" },
        { id: "ada", name: "Ada", displayOrder: 1, title: "Old", company: "Old", bio: "Old",
          imageUrl: "https://example.org/old.jpg", linkedinUrl: "https://example.org/old", clerkUserId: "ada-owner" }] } } });
    const read = () => db.session.findUniqueOrThrow({ where: { id: row.id }, include: { speakers: { orderBy: { displayOrder: "asc" } } } });
    return { db, event, row, read };
  }

  it.each(doors)("%s metadata-only save preserves foreign strict identities, profiles, links and order", async (door) => {
    const { db, event, row, read } = await importedLineup();
    await db.session.update({ where: { id: row.id }, data: { speakerName: 'Alex Rivera' } });
    await db.sessionSpeaker.update({ where: { id: 'ada' }, data: { name: 'Alex R. Rivera', clerkUserId: 'foreign-account' } });
    const before = await read();
    const profile = await findPublicEventSpeaker(event.slug, 'alex-r-rivera');
    const result = await save(door, event.id, row.id, { speakerTitle: 'Host' });
    expect((await read()).speakers).toEqual(before.speakers);
    expect(await read()).toMatchObject({ speakerName: 'Alex Rivera', speakerTitle: 'Host', speakerClerkUserId: 'ada-owner' });
    expect(await findPublicEventSpeaker(event.slug, 'alex-r-rivera')).toEqual({
      ...profile, sessions: profile!.sessions.map((session) => ({ ...session, speakerTitle: 'Host' })),
    });
    expect(profile?.speakerName).toBe('Alex R. Rivera');
    expect(JSON.stringify(result)).not.toContain('foreign-account');
    if (door === 'organizer') {
      expect(result).toHaveProperty('speakers', before.speakers.map(({ sessionId: _s, clerkUserId: _c, ...speaker }) => speaker));
    } else {
      expect(result).not.toHaveProperty('speakers');
      expect(JSON.stringify(result)).not.toMatch(/Alex R\.|old\.jpg/);
    }
  });

  it.each(doors)('%s allows a strict variant rename without claiming the other profile', async (door) => {
    const { db, event, row, read } = await importedLineup();
    await db.sessionSpeaker.update({ where: { id: 'grace' }, data: { name: 'Ada B. Lovelace', clerkUserId: 'foreign-account' } });
    const before = await read();
    await save(door, event.id, row.id, { speakerName: 'Ada Lovelace', speakerTitle: 'New title' });
    const after = await read();
    expect(after.speakers[0]).toEqual(before.speakers[0]);
    expect(after.speakers[1]).toEqual({ ...before.speakers[1], name: 'Ada Lovelace', title: 'New title', clerkUserId: null, bio: null, company: null, imageUrl: null, linkedinUrl: null });
    expect((await findPublicEventSpeaker(event.slug, 'ada-b-lovelace'))?.display.jobTitle).toBe('Admiral');
    expect((await findPublicEventSpeaker(event.slug, 'ada-lovelace'))?.display.jobTitle).toBe('New title');
  });

  it.each(doors.flatMap((door) => [false, true].map((shared) => [door, shared] as const)))('%s rename-away uses exact shared ownership=%s', async (door, shared) => {
    const { db, event, row, read } = await importedLineup();
    await db.session.update({ where: { id: row.id }, data: { speakerName: 'Ada Lovelace', speakerTitle: null, speakerCompany: null, speakerBio: null, speakerPhoto: null, speakerLinkedin: null } });
    await db.sessionSpeaker.update({ where: { id: 'ada' }, data: { name: 'Ada B. Lovelace', clerkUserId: shared ? 'ada-owner' : 'foreign-account' } });
    const before = await read();
    const result = await save(door, event.id, row.id, { speakerName: 'Grace Hopper' });
    const after = await read();
    expect(after.speakers.find((r) => r.id === 'grace')).toEqual(before.speakers[0]);
    expect(after.speakers.find((r) => r.id === 'ada')).toEqual(shared ? { ...before.speakers[1], name: 'Grace Hopper', clerkUserId: null,
      title: null, company: null, bio: null, imageUrl: null, linkedinUrl: null } : before.speakers[1]);
    expect(after.speakers.map((r) => [r.name, r.displayOrder])).toEqual(shared ? [['Grace', 0], ['Grace Hopper', 1]] : [['Grace Hopper', -1], ['Grace', 0], ['Ada B. Lovelace', 1]]);
    expect(after.speakerClerkUserId).toBeNull();
    expect(JSON.stringify(result)).not.toContain('foreign-account');
    expect((await findPublicEventSpeaker(event.slug, 'grace-hopper'))?.display.bio).toBeNull();
  });

  it.each(doors)("%s preserves imported order on unchanged-name and title-only saves", async (door) => {
    const { event, row, read } = await importedLineup();
    for (const patch of [{ speakerName: "Ada" }, { speakerTitle: "Host" }]) {
      await save(door, event.id, row.id, patch);
      expect((await read()).speakers.map(({ id, displayOrder }) => [id, displayOrder])).toEqual([["grace", 0], ["ada", 1]]);
      const profile = await findPublicEventSpeaker(event.slug, row.id);
      expect(profile?.speakerName).toBe("Grace");
      expect(profile?.sessions[0].speakers.map(({ name }) => name)).toEqual(["Grace", "Ada"]);
    }
    if (door !== "mcp-speaker") {
      await save(door, event.id, row.id, { title: "Retitled" });
      expect((await read()).speakers.map(({ id, displayOrder }) => [id, displayOrder])).toEqual([["grace", 0], ["ada", 1]]);
    }
  });

  it.each(doors.flatMap((door) => [
    [door, "speakerTitle", "title", "jobTitle", "Host"],
    [door, "speakerCompany", "company", "company", "Engines"],
    [door, "speakerBio", "bio", "bio", "Current biography"],
    [door, "speakerPhoto", "imageUrl", "photo", "https://example.org/current.jpg"],
    [door, "speakerLinkedin", "linkedinUrl", "linkedinUrl", "https://example.org/current"],
  ] as const))("%s refreshes metadata-only %s in storage and public output", async (door, field, rowField, displayField, value) => {
    const { event, row, read } = await importedLineup();
    const before = await read();
    await save(door, event.id, row.id, { [field]: value });
    const after = await read();
    expect(after).toMatchObject({ [field]: value });
    expect(after.speakers).toEqual([before.speakers[0], { ...before.speakers[1], [rowField]: value }]);
    expect((await findPublicEventSpeaker(event.slug, "ada"))?.display).toMatchObject({ [displayField]: value });
  });

  it.each([
    ["speakerName", "name", "Ada"], ["speakerTitle", "title", "Host"],
    ["speakerCompany", "company", "Engines"], ["speakerBio", "bio", "Current biography"],
    ["speakerPhoto", "imageUrl", "https://example.org/current.jpg"],
    ["speakerLinkedin", "linkedinUrl", "https://example.org/current"], ["speakerXHandle", null, "ada"],
  ] as const)("organizer returns synchronized %s for the schedule client merge", async (field, rowField, value) => {
    const { event, row, read } = await importedLineup();
    const before = await read();
    const returned = await organizerSave(event.id, row.id, { [field]: value });
    const expected = before.speakers.map(({ sessionId: _sessionId, clerkUserId: _clerkUserId, ...speaker }) => speaker);
    if (rowField) Object.assign(expected[1]!, { [rowField]: value });
    expect(returned).toMatchObject({ [field]: value });
    if (!returned.success) throw new Error(returned.error);
    if (rowField) expect(returned.speakers).toEqual(expected);
    else expect(returned).not.toHaveProperty('speakers');
    const client = [before].map((s) => s.id === row.id ? { ...s, ...returned } : s);
    expect(client[0]!.speakers).toEqual(rowField ? expected : before.speakers);
  });

  it.each(doors)("%s selects an existing row from a combined label and rolls back a real rename clash", async (door) => {
    const { db, event, row, read } = await importedLineup();
    await db.session.update({ where: { id: row.id }, data: { speakerName: "Ada & Grace", speakerClerkUserId: null } });
    await save(door, event.id, row.id, { speakerName: "Ada" });
    expect((await read()).speakers.map(({ id, name, displayOrder }) => [id, name, displayOrder]))
      .toEqual([["grace", "Grace", 0], ["ada", "Ada", 1]]);
    await db.session.update({ where: { id: row.id }, data: { speakerClerkUserId: "ada-owner" } });
    const before = await read();
    const saving = save(door, event.id, row.id, { speakerName: " grace  ", speakerTitle: "Must roll back" });
    if (door === "organizer") expect(await saving).toEqual({ success: false, code: 'ERR_API_006', error: "This speaker is already on the session lineup. Remove that row before making them the primary speaker." });
    else await expect(saving).rejects.toThrow("conflict: Grace is already on this session's lineup. Remove that row before making them the primary speaker.");
    expect(await read()).toEqual(before);
    expect((await findPublicEventSpeaker(event.slug, "ada"))?.speakerName).toBe("Ada");
  });

  it.each(doors)("%s uses the shared field ownership decision with legacy duplicates", async (door) => {
    const { db, event, row, read } = await importedLineup();
    await db.sessionSpeaker.create({ data: { sessionId: row.id, name: ' ADA ', displayOrder: 9 } });
    for (const [field, rowField, value] of [
      ['speakerName', 'name', 'Ada'], ['speakerTitle', 'title', 'Host'], ['speakerCompany', 'company', 'Engines'],
      ['speakerPhoto', 'imageUrl', 'https://example.org/new.jpg'], ['speakerLinkedin', 'linkedinUrl', 'https://example.org/new'],
      ['speakerBio', 'bio', 'New bio'], ['speakerXHandle', null, 'ada'], ['title', null, 'New title'],
    ] as const) {
      const before = await read();
      sql.length = 0;
      const saving = save(door, event.id, row.id, { [field]: value });
      if (door === 'mcp-speaker' && field === 'title') {
        await expect(saving).rejects.toThrow('No speaker fields provided to update');
      } else {
        const result = await saving;
        expect(result).not.toHaveProperty('error');
        if (door === 'organizer' && rowField) expect(result).toHaveProperty('speakers');
        else expect(result).not.toHaveProperty('speakers');
        expect(await read()).toMatchObject({ [field]: value });
      }
      expect(sql.filter((statement) => statement.includes('FOR UPDATE'))).toHaveLength(rowField ? 1 : 0);
      const expected = before.speakers.map((speaker) => speaker.id === 'ada' && rowField ? { ...speaker, [rowField]: value } : speaker);
      expect((await read()).speakers).toEqual(expected);
    }
    // Only the organizer exposes coSpeakers; MCP manages rows with create/unlink_speaker tools.
    const before = await read();
    sql.length = 0;
    if (door === 'organizer') {
      const result = await organizerSave(event.id, row.id, { coSpeakers: [] });
      expect(result).toMatchObject({ speakers: [expect.objectContaining({ id: 'ada' })] });
      expect((await read()).speakers).toEqual([{ ...before.speakers[1], displayOrder: 0 }]);
      expect(sql.filter((statement) => statement.includes('FOR UPDATE'))).toHaveLength(1);
    } else {
      const ctx = { keyId: 'fixture-key', eventId: event.id, scopes: ['mcp'], role: 'speaker_admin' as const };
      await expect((door === 'mcp-session' ? mcpSave : mcpSpeakerSave)({ sessionId: row.id, coSpeakers: [] }, ctx)).rejects.toThrow(/No .*fields/);
      expect(await read()).toEqual(before);
      expect(sql.some((statement) => statement.includes('FOR UPDATE'))).toBe(false);
    }
  });

  it.each(doors)("%s keeps strict middle-initial identities separate and atomically refuses a collision", async (door) => {
    const { db, event, row, read } = await importedLineup();
    await db.session.update({ where: { id: row.id }, data: { speakerName: 'Alex Rivera' } });
    await db.sessionSpeaker.update({ where: { id: 'ada' }, data: { name: 'Alex Rivera' } });
    await db.sessionSpeaker.update({ where: { id: 'grace' }, data: { name: 'Alex R. Rivera' } });
    const before = await read();
    const saving = save(door, event.id, row.id, { speakerName: 'Alex R. Rivera', speakerTitle: 'Must roll back' });
    if (door === 'organizer') expect(await saving).toEqual({ success: false, code: 'ERR_API_006', error: 'This speaker is already on the session lineup. Remove that row before making them the primary speaker.' });
    else await expect(saving).rejects.toMatchObject({ code: 'conflict' });
    expect(await read()).toEqual(before);
    for (const patch of [{ speakerTitle: 'Host' }, { speakerName: ' ALEX  RIVERA ' }]) {
      await save(door, event.id, row.id, patch);
      const saved = await read();
      expect(saved.speakers[0]).toEqual(before.speakers[0]);
      expect(saved.speakers[1]).toMatchObject({ id: 'ada', title: 'Host', displayOrder: 1, clerkUserId: 'ada-owner' });
    }
    const profile = await findPublicEventSpeaker(event.slug, row.id);
    expect(profile?.sessions[0].speakers.map(({ name }) => name)).toEqual(['Alex R. Rivera', 'ALEX  RIVERA']);
    // A combined label remains independent, including when its component already has a row.
    await save(door, event.id, row.id, { speakerName: 'Alex Rivera & Alex R. Rivera' });
    const combined = await read();
    expect(combined.speakers.map(({ id, name, displayOrder }) => [id, name, displayOrder]))
      .toEqual([['grace', 'Alex R. Rivera', 0], ['ada', 'Alex Rivera & Alex R. Rivera', 1]]);
    await save(door, event.id, row.id, { speakerBio: 'Combined biography' });
    expect((await read()).speakers[0]).toEqual(combined.speakers[0]);
  });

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
      for (let i = 0; i < names.length; i++) {
        const profile = await findPublicEventSpeaker(event.slug, `case-${i}`);
        expect(profile?.sessions.map((row) => row.id)).toEqual([`case-${i - i % 2}`, `case-${i - i % 2 + 1}`]);
      }
    }
    await db.session.deleteMany();
    const names = [...SPEAKER_WHITESPACE].map((space) => `${space}Ada${space}Lovelace${space}`);
    await db.session.createMany({ data: names.map((name, i) => session(event.id, name, { id: `space-${i}` })) });
    expect(await preview(input)).toHaveLength(1);
    const expected = names.map((_, i) => `space-${i}`).sort();
    for (const id of [expected[0], expected.at(-1)!]) {
      expect((await findPublicEventSpeaker(event.slug, id))?.sessions.map((row) => row.id)).toEqual(expected);
    }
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

  it("resolves every canonical flat-name peer from either session ID without crossing identity or eligibility boundaries", async () => {
    const { db, event, input } = await fixture();
    const names = ["Ada Lovelace", "  ada   Lovelace ", "\u00a0ADA\tLOVELACE\ufeff"];
    const ids = names.map((_, i) => `canonical-${i}`);
    await db.session.createMany({ data: names.map((name, i) => session(event.id, name, {
      id: ids[i], title: `Eligible appearance ${i}`, speakerTitle: `Owned title ${i}`,
    })) });
    await db.session.createMany({ data: [
      session(event.id, "Ada Lovelace Jr", { id: "different-name" }),
      session(event.id, names[1], { id: "unpublished", isPublished: false }),
      ...(["BREAK", "LUNCH", "NETWORKING"] satisfies Array<Prisma.SessionCreateManyInput["sessionType"]>)
        .map((sessionType) => session(event.id, names[1], { id: sessionType, sessionType })),
      session(event.id, names[1], { id: "before-window", startTime: new Date(start.getTime() - 1) }),
      session(event.id, names[1], { id: "after-window", endTime: new Date(end.getTime() + 1) }),
      session(event.id, names[1], { id: "zero-duration", endTime: start }),
      session(event.id, names[1], { id: "negative-duration", endTime: new Date(start.getTime() - 1) }),
    ] });
    // A stale flat label must never select an unrelated named panel member.
    await db.session.create({ data: { ...session(event.id, names[0], { id: "row-backed" }),
      speakers: { create: { name: "Grace Hopper", title: "Row-owned title" } },
    } });
    const foreign = await fixture("foreign-flat-peer");
    await db.session.create({ data: session(foreign.event.id, names[1], { id: "foreign-peer" }) });
    const roster = await preview(input);
    expect(roster.filter((person) => publicSpeakerNameKey(person.name) === "ada lovelace")).toEqual([
      { name: names[0], title: "Owned title 0", photo: null, company: null },
    ]);
    const html = renderToStaticMarkup(await SpeakersPage({ params: Promise.resolve({ eventSlug: event.slug }) }));
    for (let i = 0; i < ids.length; i++) {
      expect(html).toContain(`Eligible appearance ${i}`);
      reads.length = 0;
      const profile = await findPublicEventSpeaker(event.slug, ids[i]);
      expect(profile?.sessions.map((row) => row.id)).toEqual(ids);
      expect(profile?.display.jobTitle).toBe(`Owned title ${i}`);
      expect(reads).toEqual([{ operation: "findFirst", rows: 1 }, { operation: "$queryRaw", rows: 3 }]);
    }
    expect((await findPublicEventSpeaker(event.slug, "ada-lovelace"))?.sessions.map((row) => row.id)).toEqual(ids);
    expect((await findPublicEventSpeaker(event.slug, "row-backed"))?.speakerName).toBe("Grace Hopper");
    for (const data of [{ visibility: "PRIVATE" }, { status: "DRAFT" }, { status: "CANCELLED" }, { scheduleStatus: "DRAFT" }] satisfies Prisma.EventUpdateInput[]) {
      await db.event.update({ where: { id: event.id }, data });
      for (const id of ids) expect(await findPublicEventSpeaker(event.slug, id)).toBeNull();
      await db.event.update({ where: { id: event.id }, data: { visibility: "PUBLIC", status: "PUBLISHED", scheduleStatus: "PUBLISHED" } });
    }
  });

  it("includes matching row-backed appearances from both session IDs and the slug while excluding stale flat labels in SQL", async () => {
    const { db, event } = await fixture();
    const flat = await db.session.create({ data: session(event.id, "Ada Lovelace", {
      id: "matching-first", speakerTitle: "Flat-owned title",
    }) });
    const mixed = await db.session.create({ data: { ...session(event.id, "  ada\tLOVELACE ", {
      id: "matching-second", speakerTitle: "Flat fallback title",
    }), speakers: { create: [
      { name: "\u00a0ADA  Lovelace\ufeff", displayOrder: 0, title: "Row-owned title" },
      { name: "Grace Hopper", displayOrder: 1, title: "Unrelated title" },
    ] } } });
    await db.session.create({ data: { ...session(event.id, "Ada Lovelace", { id: "stale-flat" }),
      speakers: { create: { name: "Grace Hopper" } },
    } });
    await db.session.create({ data: { ...session(event.id, "Ada Lovelace", { id: "different-row" }),
      speakers: { create: { name: "Ada Lovelace Jr" } },
    } });
    for (const [key, title] of [
      [flat.id, "Flat-owned title"], [mixed.id, "Row-owned title"], ["ada-lovelace", "Flat-owned title"],
    ]) {
      reads.length = 0;
      const profile = await findPublicEventSpeaker(event.slug, key);
      expect(profile?.sessions.map((row) => row.id)).toEqual([flat.id, mixed.id]);
      expect(profile?.display.jobTitle).toBe(title);
      expect(profile).toMatchObject({ speakerName: "Ada Lovelace", speakerSlug: "ada-lovelace" });
      if (key === flat.id) {
        // Compare the real SQL result with the fake using the very same persisted stale rows.
        const sources = await db.session.findMany({ where: { eventId: event.id }, include: { speakers: true } });
        const stale = sources.find((row) => row.id === 'stale-flat')!;
        expect(stale.speakers.map((row) => row.name)).toEqual(['Grace Hopper']);
        expect(directorySpeakerIdentities(stale).map((person) => person.name)).toEqual(['Grace Hopper']);
        const query = sql.find((query) => query.includes('input AS'))!;
        expect(publicSpeakerPeerFake({ sql: query.replace(/\$\d+/g, '?'), values: peerArguments[0] }, sources, [event]).map(({ id }) => ({ id })))
          .toEqual([{ id: flat.id }, { id: mixed.id }]);
        // SQL must include the matching row and exclude both stale labels before hydration.
        expect(reads).toEqual([
          { operation: "findFirst", rows: 1 }, { operation: "$queryRaw", rows: 2 },
        ]);
      }
    }
  });

  it("reads canonical peers once with match-bounded transfer while returning the complete ordered profile", async () => {
    const { db, event } = await fixture();
    const ids = Array.from({ length: 1005 }, (_, i) => `peer-${String(i).padStart(4, "0")}`);
    await db.session.createMany({ data: ids.map((id, i) => session(event.id, i % 2 ? "  ada\t LOVELACE " : "Ada Lovelace", {
      id, startTime: new Date(start.getTime() + (1004 - i) * 1000),
    })) });
    await db.session.createMany({ data: Array.from({ length: 2000 }, (_, i) => session(event.id, "Someone Else", { id: `other-${i}` })) });
    for (const id of [ids[0], ids[1004]]) {
      reads.length = 0; sql.length = 0; argumentsSize.length = 0;
      peerReadCount = 0; peerReadLimit = 1; peerArguments.length = 0;
      const profile = await findPublicEventSpeaker(event.slug, id);
      expect(profile?.sessions.map((row) => row.id)).toEqual([...ids].reverse());
      expect(profile?.sessions.every((row) => Array.isArray(row.speakers) && row.speakers.length === 0)).toBe(true);
      expect(reads).toEqual([
        { operation: "findFirst", rows: 1 }, { operation: "$queryRaw", rows: 1005 },
      ]);
      const peerQueries = sql.map((query, index) => ({ query, args: argumentsSize[index] }))
        .filter(({ query }) => query.includes('input AS'));
      expect(peerQueries).toHaveLength(1);
      expect(peerArguments[0]).toHaveLength(5);
      expect(new Set(profile?.sessions.map((row) => row.id)).size).toBe(1005);
      for (const { query, args } of peerQueries) {
        expect(query).not.toContain('LIMIT');
        expect(query).toContain('LEFT JOIN LATERAL');
        expect(query.match(/"SessionSpeaker"/g)).toHaveLength(1);
        expect(Buffer.byteLength(query)).toBeLessThan(2000);
        expect(args.bytes).toBeLessThan(600);
      }
      expect(peerQueries.map(({ args }) => args.count)).toEqual([5]);
      await mkdir('.audit/778f4', { recursive: true });
      await writeFile('.audit/778f4/peer-query-receipt.json', JSON.stringify({ matches: ids.length,
        unrelated: 2000, reads, queryCount: peerQueries.length, sqlBytes: Buffer.byteLength(peerQueries[0].query),
        parameterCount: peerQueries[0].args.count, parameterBytes: peerQueries[0].args.bytes }, null, 2));
    }
  });

  it("aggregates speaker JSON only for matched appearances in one statement", async () => {
    const { db, event } = await fixture();
    await db.session.createMany({ data: Array.from({ length: 202 }, (_, i) => session(event.id, 'Stale', { id: `work-${i}` })) });
    await db.sessionSpeaker.createMany({ data: Array.from({ length: 202 }, (_, i) => ({ sessionId: `work-${i}`, name: i < 2 ? 'Ada' : 'Other', displayOrder: 0 })) });
    const query = speakerPeerQuery(event.id, 'ada');
    reads.length = 0;
    expect(await (state.client as typeof db).$queryRaw(query)).toHaveLength(2);
    expect(reads).toEqual([{ operation: '$queryRaw', rows: 2 }]);
    type Plan = { Output?: string[]; Plans?: Plan[]; 'Actual Loops': number };
    const result = await db.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: Plan }> }>>(Prisma.sql`EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) ${query}`);
    const aggregates: Plan[] = [];
    const walk = (plan: Plan) => {
      if (plan.Output?.some((output) => output.includes('jsonb_agg('))) aggregates.push(plan);
      plan.Plans?.forEach(walk);
    };
    walk(result[0]['QUERY PLAN'][0].Plan);
    expect(aggregates).toHaveLength(1);
    expect(aggregates[0]['Actual Loops']).toBe(2);
    await mkdir('.audit/778f6', { recursive: true });
    await writeFile('.audit/778f6/peer-plan.json', JSON.stringify(result, null, 2));
  });

  it.each([1, 99, 100, 101, 200])("returns all %i appearances across former page boundaries with one peer query", async (count) => {
    const { db, event } = await fixture();
    const ids = Array.from({ length: count }, (_, i) => `boundary-${String(i).padStart(3, "0")}`);
    await db.session.createMany({ data: ids.map((id) => session(event.id, "Ada", { id })) });
    reads.length = 0;
    const profile = await findPublicEventSpeaker(event.slug, ids[0]);
    expect(profile?.sessions.map(({ id }) => id)).toEqual(ids);
    expect(reads).toEqual([{ operation: "findFirst", rows: 1 }, { operation: "$queryRaw", rows: count }]);
  });

  it("orders peer sessions and tied lineup rows by PostgreSQL C bytes", async () => {
    const { db, event } = await fixture();
    await db.$executeRaw`ALTER TABLE "SessionSpeaker" ALTER COLUMN id TYPE text COLLATE "en-x-icu"`;
    try {
      const ids = ["𐀀", "\ue000", "a", "B"];
      await db.session.createMany({ data: ids.map((id) => session(event.id, "Ada", { id })) });
      await db.sessionSpeaker.createMany({ data: ids.map((id) => ({ id: `row-${id}`, sessionId: "B", name: "Ada", title: id, displayOrder: 0 })) });
      const profile = await findPublicEventSpeaker(event.slug, "a");
      expect(profile?.sessions.map(({ id }) => id)).toEqual(["B", "a", "\ue000", "𐀀"]);
      expect(profile?.sessions[0].speakers.map(({ title }) => title)).toEqual(["B", "a", "\ue000", "𐀀"]);
      expect((await findPublicEventSpeaker(event.slug, "B"))?.display.jobTitle).toBe("B");
      for (const key of ["B", "ada"]) {
        const result = await findPublicEventSpeaker(event.slug, key);
        expect(result).toMatchObject({ speakerName: "Ada", speakerSlug: "ada", display: { jobTitle: "B" } });
        expect(result?.sessions.map(({ id }) => id)).toEqual(["B", "a", "\ue000", "\u{10000}"]);
        expect(orderedSpeakerRows(result?.sessions[0].speakers).map(({ title }) => title)).toEqual(["B", "a", "\ue000", "\u{10000}"]);
      }
    } finally {
      await db.$executeRaw`ALTER TABLE "SessionSpeaker" ALTER COLUMN id TYPE text COLLATE "default"`;
    }
  });

  it("chooses the same tied Ada/Grace identity through Prisma anchors and SQL peers", async () => {
    const { db, event } = await fixture();
    await db.$executeRaw`ALTER TABLE "SessionSpeaker" ALTER COLUMN id TYPE text COLLATE "en-x-icu"`;
    try {
      await db.session.create({ data: { ...session(event.id, "Ada & Grace", { id: "tied-anchor" }),
        speakers: { create: [{ id: "a", name: "Grace", title: "Admiral", displayOrder: 0 },
          { id: "B", name: "Ada", title: "Host", displayOrder: 0 }] } } });
      for (const key of ["tied-anchor", "ada"]) {
        reads.length = 0;
        const result = await findPublicEventSpeaker(event.slug, key);
        expect(result).toMatchObject({ speakerName: "Ada", speakerSlug: "ada", display: { jobTitle: "Host" } });
        expect(orderedSpeakerRows(result?.sessions[0].speakers).map(({ name }) => name)).toEqual(["Ada", "Grace"]);
        if (key === "tied-anchor") expect(reads).toEqual([{ operation: "findFirst", rows: 1 }, { operation: "$queryRaw", rows: 1 }]);
      }
    } finally {
      await db.$executeRaw`ALTER TABLE "SessionSpeaker" ALTER COLUMN id TYPE text COLLATE "default"`;
    }
  });

  it("uses a changed excluded-session authority before either SQL consumer transfers rows", async () => {
    const { db, event, input } = await fixture();
    await db.session.createMany({ data: [session(event.id, "Ada Lovelace", { id: "policy-talk" }),
      session(event.id, "Ada Lovelace", { id: "policy-keynote", sessionType: "KEYNOTE" }),
      session(event.id, "Keynote Only", { id: "policy-only", sessionType: "KEYNOTE" })] });
    expect((await preview(input)).map((row) => row.name)).toEqual(["Ada Lovelace"]);
    reads.length = 0;
    const profile = await findPublicEventSpeaker(event.slug, "policy-talk");
    expect(profile?.sessions.map((row) => row.id)).toEqual(["policy-talk"]);
    expect(reads).toEqual([{ operation: "findFirst", rows: 1 }, { operation: "$queryRaw", rows: 1 }]);
  });

  it("renders one canonical display for equivalent IDs and slug while keeping owned snapshots", async () => {
    const { db, event } = await fixture();
    await db.session.createMany({ data: [session(event.id, " Ada Lovelace ", { id: "display-A", speakerTitle: "First title" }),
      session(event.id, " ada\t LOVELACE ", { id: "display-a", speakerTitle: "Second title" })] });
    await db.sessionPullQuote.create({ data: { eventId: event.id, sessionId: "display-A", quoteText: "Fixture quote", status: "PUBLISHED", source: "MANUAL" } });
    for (const [key, title] of [["display-A", "First title"], ["display-a", "Second title"], ["ada-lovelace", "First title"]]) {
      const profile = await findPublicEventSpeaker(event.slug, key);
      expect(profile).toMatchObject({ speakerName: "Ada Lovelace", speakerSlug: "ada-lovelace", display: { jobTitle: title } });
      expect(profile?.sessions.map((row) => row.id)).toEqual(["display-A", "display-a"]);
      const props = { params: Promise.resolve({ eventSlug: event.slug, speakerId: key }) };
      expect(await generateMetadata(props)).toEqual({ title: "Ada Lovelace — Roster gathering",
        description: "Speaker profile for Ada Lovelace at Roster gathering" });
      const html = renderToStaticMarkup(await ProfilePage(props));
      expect(html).toMatch(/<h1[^>]*>Ada Lovelace<\/h1>/);
      expect(html).toContain('id="ada-lovelace"');
      expect(html).toContain('alt="Pull quote from Ada Lovelace"');
      for (const id of ["display-A", "display-a"]) expect(html).toContain(`/schedule/${id}`);
    }
  });

  it("keeps combined flat labels distinct from individual named rows", async () => {
    const { db, event, input } = await fixture();
    const flat = await db.session.create({ data: session(event.id, "Ada & Grace", { id: "combined-flat" }) });
    const panel = await db.session.create({ data: { ...session(event.id, "Ada & Grace", { id: "combined-panel" }),
      speakers: { create: [{ name: "Ada", displayOrder: 0 }, { name: "Grace", displayOrder: 1 }] } } });
    expect((await preview(input)).map((person) => person.name)).toEqual(['Ada & Grace', 'Ada', 'Grace']);
    for (const key of [flat.id, "ada-grace"]) {
      expect((await findPublicEventSpeaker(event.slug, key))?.sessions.map((row) => row.id)).toEqual([flat.id]);
    }
    for (const key of [panel.id, "ada", "grace"]) {
      expect((await findPublicEventSpeaker(event.slug, key))?.sessions.map((row) => row.id)).toEqual([panel.id]);
    }
  });

  it("keeps completed public events with a legacy null schedule eligible", async () => {
    const { db, event, input } = await fixture();
    await db.session.create({ data: session(event.id, "Ada Lovelace", { id: "completed-peer" }) });
    await db.event.update({ where: { id: event.id }, data: { status: "COMPLETED", scheduleStatus: null } });
    expect((await preview(input)).map((row) => row.name)).toEqual(["Ada Lovelace"]);
    for (const key of ["completed-peer", "ada-lovelace"]) {
      const profile = await findPublicEventSpeaker(event.slug, key);
      expect(profile?.speakerName).toBe("Ada Lovelace");
      expect(profile?.sessions.map((row) => row.id)).toEqual(["completed-peer"]);
    }
  });

}, { runChild: createSetsidPostgresRunner(), createClient: (databaseUrl) => {
  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }), log: [{ emit: "event", level: "query" }] });
  client.$on("query", (event) => {
    sql.push(event.query);
    const args: unknown[] = JSON.parse(event.params);
    if (event.query.includes('input AS')) peerArguments.push(args);
    argumentsSize.push({ count: args.length, bytes: Buffer.byteLength(event.params), limit: args.at(-1) });
  });
  return client;
} });
