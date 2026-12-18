/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import * as settings from "@/app/(admin)/organizer/events/[slug]/settings/actions/program";
import * as schedule from "@/app/(admin)/organizer/events/[slug]/schedule/actions";
import { scheduleAcceptedTalk } from "@/lib/schedule-service";
import { trackLabel } from "@/lib/reports/program-report-rows";
import { resolvePreferredTrack } from "@/lib/track-write-service";
import { normalizeTrackName } from "@/lib/track-management";

const state = vi.hoisted(() => ({ client: undefined as unknown, revalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: vi.fn().mockResolvedValue("organizer-test") }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
import { handleMcpRequest } from "@/lib/mcp-server";

async function call(eventId: string, trackId: string, name: string) {
  return handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "update_track", arguments: { trackId, name },
  } }, { keyId: "integration-principal", role: "event_admin", eventId, scopes: ["mcp"] });
}
function result(response: Awaited<ReturnType<typeof call>>) {
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text) as { id: string; name: string };
}

const doors = ["mcp", "settings", "schedule"] as const;
const COLLISION = "Track name already exists in this event";
const SCOPE = "Track is outside this API key's event scope";
type DoorRefusal = Error & { publicJson: string };
function publishedDoorMessage(door: typeof doors[number], rename: boolean) {
  // update_track and create_track publish different canonical internal texts. Settings and schedule still throw their own collision text.
  if (door === "mcp") return rename ? "Internal server error" : "Failed to create track";
  return COLLISION;
}
function throwPublic(response: { error?: { message: string } }): never {
  const error = new Error(response.error!.message) as DoorRefusal;
  error.publicJson = JSON.stringify(response);
  throw error;
}
async function write(door: typeof doors[number], eventId: string, trackId: string | null, name: string) {
  if (door === "mcp") {
    if (trackId) {
      const response = await call(eventId, trackId, name);
      if (response.error) throwPublic(response);
      return result(response);
    }
    const response = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "create_track", arguments: { name, confirm: true },
    } }, { keyId: "integration-principal", role: "event_admin", eventId, scopes: ["mcp"] });
    if (response.error) throwPublic(response);
    return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
  }
  if (door === "settings") return trackId ? settings.updateTrack(trackId, { name }) : settings.createTrack(eventId, { name, description: null, color: null, roomId: null });
  return trackId ? schedule.updateTrack(eventId, trackId, { name }) : schedule.createTrack(eventId, { name });
}
const writers = doors.flatMap(door => [false, true].map(rename => ({ door, rename })));
const pairs = writers.flatMap((left, index) => writers.slice(index + 1).map(right => ({ left, right })));

describeWithPostgres("MCP update_track PostgreSQL (#105)", getDb => {
  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      name: "Track rename proof", slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const first = await db.track.create({ data: { eventId: event.id, name: "First" } });
    const second = await db.track.create({ data: { eventId: event.id, name: "Second" } });
    state.revalidate.mockReset();
    state.client = db;
    return { db, event, first, second };
  }

  it("rechecks overlapping real rename transactions so only one normalized name commits", async () => {
    const { db, event, first, second } = await fixture();
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const snapshots: unknown[][] = [];
    const timer = setTimeout(release, 5_000);
    state.client = db.$extends({ query: { track: {
      async findMany({ args, query }) {
        const rows = await query(args);
        if (snapshots.length < 2) {
          snapshots.push(rows.map(row => row.name).sort());
          if (snapshots.length === 2) release();
          await barrier;
          expect(snapshots).toEqual([["First", "Second"], ["First", "Second"]]);
        }
        return rows;
      },
    } } });
    try {
      const responses = await Promise.all([call(event.id, first.id, " Race Track "), call(event.id, second.id, "rAcE tRaCk")]);
      expect(snapshots).toHaveLength(2);
      const successes = responses.filter(response => !response.error).map(result);
      expect(successes).toHaveLength(1);
      const failures = responses.filter(response => response.error);
      expect(failures.map(response => response.error)).toEqual([{ code: -32000, message: "Internal server error" }]);
      expect(JSON.stringify(responses)).not.toContain(COLLISION);
      const rows = await db.track.findMany({ where: { eventId: event.id }, orderBy: { name: "asc" } });
      const names = rows.map(row => normalizeTrackName(row.name));
      expect(new Set(names).size).toBe(2);
      expect(names.filter(name => name === "race track")).toHaveLength(1);
      const winner = successes[0];
      const loser = winner.id === first.id ? second : first;
      expect(rows.find(row => row.id === loser.id)).toEqual(loser);
      expect(rows.find(row => row.id === winner.id)?.name).toBe(winner.name);
      expect(await db.auditLog.findMany({ where: { action: "MCP_UPDATE_TRACK", entityId: { in: [first.id, second.id] } } })).toEqual([
        expect.objectContaining({ entityId: winner.id, diff: {
          eventId: event.id, principalType: "API_KEY", previous: { name: winner.id === first.id ? first.name : second.name }, patch: { name: winner.name },
        } }),
      ]);
      expect(state.revalidate.mock.calls).toEqual([["/"], [`/events/${event.slug}`, "layout"]]);
    } finally {
      clearTimeout(timer);
      release();
    }
  });

  it("rolls back a real rename when its audit insertion fails", async () => {
    const { db, event, first } = await fixture();
    const preference = await submission(event.id, "fIrSt");
    const auditCount = await db.auditLog.count();
    let updated = false;
    state.client = db.$extends({ query: {
      track: { async update({ args, query }) { const row = await query(args); updated = true; return row; } },
      auditLog: { async create() { throw new Error("injected audit failure"); } },
    } });
    expect((await call(event.id, first.id, "Rollback")).error).toBeDefined();
    expect(updated).toBe(true);
    expect(await db.track.findUnique({ where: { id: first.id } })).toEqual(first);
    expect(await db.cfpSubmission.findUnique({ where: { id: preference.id } })).toEqual(preference);
    expect(await db.auditLog.count()).toBe(auditCount);
    expect(state.revalidate).not.toHaveBeenCalled();
  });

  it("keeps cross-event names reusable but refuses cross-event writes through the router", async () => {
    const { db, event, first } = await fixture();
    const foreign = await fixture();
    const before = await db.auditLog.count();
    const denied = await call(event.id, foreign.first.id, "Stolen");
    expect(denied.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(JSON.stringify(denied)).not.toContain(SCOPE);
    expect(await db.track.findUnique({ where: { id: foreign.first.id } })).toEqual(foreign.first);
    expect(await db.auditLog.count()).toBe(before);
    expect(state.revalidate).not.toHaveBeenCalled();
    result(await call(event.id, first.id, "Shared"));
    result(await call(foreign.event.id, foreign.first.id, " SHARED "));
    expect((await db.track.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("Shared");
    expect((await db.track.findUniqueOrThrow({ where: { id: foreign.first.id } })).name).toBe("SHARED");
  });

  async function submission(eventId: string, trackPreference: string) {
    return getDb().client.cfpSubmission.create({ data: {
      eventId, trackPreference, firstName: "Test", lastName: "Speaker", email: "fixture@example.invalid",
      bio: "Fixture", talkTitle: "Proof", talkAbstract: "Fixture", talkFormat: "SESSION", talkLevel: "ALL_LEVELS", status: "ACCEPTED",
    } });
  }

  it.each(doors)("%s migrates matching preferences atomically, preserves event/track scope, and survives old-name reuse in scheduling/reports", async door => {
    const { db, event, first } = await fixture();
    const foreign = await fixture();
    const preferences = await Promise.all([submission(event.id, "First"), submission(event.id, "fIrSt"), submission(event.id, "Second"), submission(event.id, " First "), submission(foreign.event.id, "First")]);
    const before = await Promise.all(preferences.map(row => resolvePreferredTrack(db, row.eventId, row.trackPreference!)));
    await write(door, event.id, first.id, "Renamed");
    for (let index = 0; index < preferences.length; index++) {
      const old = preferences[index];
      const current = await db.cfpSubmission.findUniqueOrThrow({ where: { id: old.id } });
      const changed = old.eventId === event.id && before[index]?.id === first.id;
      expect(current.trackPreference).toBe(changed ? "Renamed" : old.trackPreference);
      if (changed) expect(trackLabel(current.trackPreference, null)).toBe("Renamed");
    }
    await settings.createTrack(event.id, { name: "First", description: null, color: null, roomId: null });
    const venue = await db.venue.create({ data: { name: "Proof venue", address: "Fixture", city: "Fixture", state: "Fixture" } });
    const room = await db.room.create({ data: { venueId: venue.id, name: "Proof room" } });
    await db.event.update({ where: { id: event.id }, data: { venueId: venue.id } });
    const scheduled = await scheduleAcceptedTalk({ eventId: event.id, submissionId: preferences[1].id, roomId: room.id, startTime: new Date("2027-06-01T10:00:00Z") }, "organizer-test");
    expect(scheduled.session.trackId).toBe(first.id);
    expect(trackLabel((await db.cfpSubmission.findUniqueOrThrow({ where: { id: preferences[1].id } })).trackPreference, scheduled.session.track?.name)).toBe("Renamed");
  });

  it.each(pairs)("prevents a normalized duplicate across overlapping $left and $right writers", async ({ left, right }) => {
    const { db, event, first, second } = await fixture();
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let arrivals = 0;
    const timer = setTimeout(release, 5000);
    state.client = db.$extends({ query: { track: { async findMany({ args, query }) {
      const rows = await query(args);
      if (arrivals < 2) {
        arrivals++;
        expect(rows.map(row => row.name).sort()).toEqual(["First", "Second"]);
        if (arrivals === 2) release();
        await barrier;
      }
      return rows;
    } } } });
    try {
      const outcomes = await Promise.allSettled([
        write(left.door, event.id, left.rename ? first.id : null, " Cafe\u0301 "),
        write(right.door, event.id, right.rename ? second.id : null, "CAFÉ"),
      ]);
      expect(arrivals).toBe(2);
      expect(outcomes.some(outcome => outcome.status === "fulfilled")).toBe(true);
      const rows = await db.track.findMany({ where: { eventId: event.id } });
      expect(rows.filter(row => normalizeTrackName(row.name) === "café")).toHaveLength(1);
      for (const row of rows) expect(row.name).toBe(row.name.normalize("NFC").trim());
      for (const [index, outcome] of outcomes.entries()) {
        if (outcome.status === "rejected") {
          const writer = index === 0 ? left : right;
          expect(outcome.reason.message).toBe(publishedDoorMessage(writer.door, writer.rename));
          if (writer.door === "mcp") {
            const published = (outcome.reason as DoorRefusal).publicJson;
            expect(published).not.toContain(COLLISION);
            expect(published).not.toContain(SCOPE);
          }
          if (writer.rename) expect(rows.find(row => row.id === (index === 0 ? first.id : second.id))).toEqual(index === 0 ? first : second);
        }
      }
    } finally { clearTimeout(timer); release(); }
  });

  const normalizations = [
    { kind: "whitespace", legacy: " First ", sibling: "First", input: " First " },
    { kind: "case", legacy: "First", sibling: "FIRST", input: "fIrSt" },
    { kind: "NFC", legacy: "Cafe\u0301", sibling: "Café", input: "Cafe\u0301" },
  ];
  const collisions = doors.flatMap(door => normalizations.flatMap(normalization =>
    [true, false].map(targetFirst => ({ door, ...normalization, targetFirst }))));

  it.each(collisions)("$door rejects a $kind-only legacy collision with targetFirst=$targetFirst and preserves preference ownership", async ({ door, legacy, sibling, input, targetFirst }) => {
    const { db, event, first, second } = await fixture();
    const ordered = [first, second].sort((a, b) => a.id.localeCompare(b.id));
    const target = ordered[targetFirst ? 0 : 1];
    const other = ordered[targetFirst ? 1 : 0];
    await db.track.update({ where: { id: target.id }, data: { name: legacy } });
    await db.track.update({ where: { id: other.id }, data: { name: sibling } });
    const tracksBefore = await db.track.findMany({ where: { eventId: event.id }, orderBy: { id: "asc" } });
    expect(tracksBefore[targetFirst ? 0 : 1].id).toBe(target.id);
    const preferences = await Promise.all([submission(event.id, legacy), submission(event.id, sibling)]);
    const ownersBefore = await Promise.all(preferences.map(row => resolvePreferredTrack(db, event.id, row.trackPreference!)));
    expect(ownersBefore[0]?.id).toBe(legacy === "First" ? ordered[0].id : target.id);
    expect(ownersBefore[1]?.id).toBe(legacy === "First" ? ordered[0].id : other.id);
    const auditsBefore = await db.auditLog.count();

    // Check persisted identity/ownership even when the broken implementation succeeds.
    const outcome = await write(door, event.id, target.id, input).then(() => null, error => error);
    expect.soft(await db.track.findMany({ where: { eventId: event.id }, orderBy: { id: "asc" } })).toEqual(tracksBefore);
    for (const [index, preference] of preferences.entries()) {
      const current = await db.cfpSubmission.findUniqueOrThrow({ where: { id: preference.id } });
      expect.soft(current).toEqual(preference);
      expect.soft(await resolvePreferredTrack(db, event.id, current.trackPreference!)).toEqual(ownersBefore[index]);
    }
    expect.soft(await db.auditLog.count()).toBe(auditsBefore);
    expect.soft(state.revalidate).not.toHaveBeenCalled();
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome.message).toBe(publishedDoorMessage(door, true));
    if (door === "mcp") {
      const published = (outcome as DoorRefusal).publicJson;
      expect(published).not.toContain(COLLISION);
      expect(published).not.toContain(SCOPE);
    }
  });
}, { runChild: createSetsidPostgresRunner() });
