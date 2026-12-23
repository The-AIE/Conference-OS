/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { PRIVATE_VALUES, SEVEN_WRITERS, UNAUDITED_NOOPS, sevenWriterFixtures, type FixtureIds } from "../helpers/mcp-seven-writer-fixtures";

const database = vi.hoisted(() => ({ client: null as PrismaClient | null, cache: vi.fn(), fault: "", attempts: 0, traversals: 0 }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, {
  get: (_target, key) => {
    if (!database.client) throw new Error("Disposable test database not started");
    const value = Reflect.get(database.client, key);
    if (key === "$transaction") return async (...args: unknown[]) => {
      database.attempts++;
      const result = await Reflect.apply(value, database.client, args) as import("@/lib/services/audited-write").AuditedWriteResult<unknown>;
      if (database.fault === "shaping") Object.defineProperty(result.outcome!, "changed", { get() { throw new Error("private-format-sentinel"); } });
      if (database.fault === "serializer") result.outcome!.audit.createdAt.toISOString = () => { throw new Error("private-format-sentinel"); };
      return result;
    };
    return typeof value === "function" ? value.bind(database.client) : value;
  },
}) }));
vi.mock("@/lib/services/audited-write", async importOriginal => {
  const original = await importOriginal<typeof import("@/lib/services/audited-write")>();
  return { ...original, auditedWriteResult: (...args: Parameters<typeof original.auditedWriteResult>) => {
    if (database.fault === "receipt" || database.fault === "postCommitWarnings") Object.assign(args[0] as object, { [database.fault]: "private-format-sentinel" });
    if (database.fault === "business-serializer") {
      let visits = 0;
      const business = args[0] as { row?: Record<string, unknown> };
      if (business.row) {
        const name = business.row.name; let reads = 0;
        business.row = Object.defineProperty({ ...business.row }, "name", { enumerable: true, get() {
          if (++reads > 1) throw new Error("private-format-sentinel"); return name;
        } });
      }
      Object.defineProperty(args[0], "toJSON", { value() {
        database.traversals++;
        if (++visits > 1) throw new Error("private-format-sentinel");
        return { ...(args[0] as object) };
      } });
    }
    if (args[1]) {
      if (database.fault === "missing") args[1].audit = undefined;
      else if (database.fault === "invalid-date" || database.fault === "non-date") args[1].audit = { id: args[1].audit!.id, createdAt: database.fault === "invalid-date" ? new Date(NaN) : "private-format-sentinel" as unknown as Date };
    }
    return original.auditedWriteResult(...args);
  } };
});
vi.mock("next/cache", () => ({ revalidatePath: database.cache }));
import { handleMcpRequest } from "@/lib/mcp-server";
const invoke = (name: string, args: object, role: "cos_admin" | null = "cos_admin") => handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { keyId: "receipt-fixture-actor", principalType: "API_KEY", eventId: null, scopes: ["mcp"], role });
const decode = (response: Awaited<ReturnType<typeof invoke>>) => { expect(response.error).toBeUndefined(); return JSON.parse((response.result as { content: { text: string }[] }).content[0].text); };

describeWithPostgres("Seven published MCP writers resolve to PostgreSQL audits (#224)", getDb => {
  let ids: FixtureIds;
  beforeEach(async () => {
    const db = database.client = getDb().client;
    database.cache.mockReset(); database.fault = ""; database.attempts = 0; database.traversals = 0;
    vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {});
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS receipt_reject_audit ON "AuditLog"');
    await db.auditLog.deleteMany(); await db.sessionSpeaker.deleteMany(); await db.session.deleteMany(); await db.track.deleteMany(); await db.event.deleteMany(); await db.room.deleteMany(); await db.venue.deleteMany();
    const venue = await db.venue.create({ data: { name: "Venue", website: "https://old.example.invalid", address: "Street", city: "City", state: "State", zip: "12345" } });
    const room = await db.room.create({ data: { venueId: venue.id, name: "Room", avEquipment: { projector: true } } });
    const event = await db.event.create({ data: { name: "Receipt fixture", slug: "receipt-fixture", startDate: new Date("2027-01-01"), endDate: new Date("2027-01-02") } });
    const sessionData = { eventId: event.id, title: "Receipt fixture", startTime: event.startDate, endTime: event.endDate };
    const createSession = await db.session.create({ data: { ...sessionData, speakerName: "Primary", speakerClerkUserId: "private-account" } });
    const unlinkSession = await db.session.create({ data: sessionData });
    const speaker = await db.sessionSpeaker.create({ data: { sessionId: unlinkSession.id, name: "Existing" } });
    ids = { event: event.id, createSession: createSession.id, unlinkSession: unlinkSession.id, speaker: speaker.id, venue: venue.id, room: room.id };
  });
  afterEach(async () => { await getDb().client.$executeRawUnsafe('DROP TRIGGER IF EXISTS receipt_reject_audit ON "AuditLog"'); vi.restoreAllMocks(); });
  async function snapshot() {
    const db = getDb().client;
    return { tracks: await db.track.findMany({ orderBy: { id: "asc" } }), speakers: await db.sessionSpeaker.findMany({ orderBy: { id: "asc" } }), venues: await db.venue.findMany({ orderBy: { id: "asc" } }), rooms: await db.room.findMany({ orderBy: { id: "asc" } }), audits: await db.auditLog.findMany({ orderBy: { id: "asc" } }) };
  }
  it.each(SEVEN_WRITERS)("%s validates stateful business once before its PostgreSQL commit", async name => {
    database.fault = "business-serializer";
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    const value = decode(await invoke(name, f.args));
    const stored = await snapshot();
    expect(database.traversals).toBe(1); expect(stored.audits).toHaveLength(1);
    expect(value.receipt.auditId).toBe(stored.audits[0].id); expect(value).not.toHaveProperty("postCommitWarnings");
    if ((UNAUDITED_NOOPS as readonly string[]).includes(name)) {
      const invalidations = database.cache.mock.calls.length;
      const repeat = decode(await invoke(name, f.args));
      expect(repeat).not.toHaveProperty("receipt"); expect(repeat).not.toHaveProperty("postCommitWarnings");
      expect(await snapshot()).toEqual(stored); expect(database.cache).toHaveBeenCalledTimes(invalidations);
    }
  });
  it("stores and audits create defaults once without null-to-null venue or room changes", async () => {
    const venue = decode(await invoke("create_venue", { name: "New", address: "Street", city: "City", state: "State", zip: "12345", website: null, confirm: true }));
    const room = decode(await invoke("create_room", { venueId: venue.id, name: "New", roomType: "BREAKOUT", floor: null, notes: null, confirm: true }));
    const stored = await snapshot(); expect(stored.audits).toHaveLength(2);
    expect(stored.venues.find(row => row.id === venue.id)?.country).toBe("USA");
    expect(stored.rooms.find(row => row.id === room.id)).toMatchObject({ floor: null, notes: null, accessibleEntrance: true });
    const venueDiff = stored.audits.find(row => row.id === venue.receipt.auditId)!.diff;
    const roomDiff = stored.audits.find(row => row.id === room.receipt.auditId)!.diff;
    expect(venueDiff).toMatchObject({ country: { before: null, after: "USA" } }); expect(venueDiff).not.toHaveProperty("website");
    expect(roomDiff).toMatchObject({ accessibleEntrance: { before: null, after: true } });
    expect(roomDiff).not.toHaveProperty("floor"); expect(roomDiff).not.toHaveProperty("notes");
    expect(venue.receipt.changed[0].fields).toContain("country");
    expect(room.receipt.changed[0].fields).not.toContain("floor"); expect(room.receipt.changed[0].fields).not.toContain("notes");
  });
  it.each(SEVEN_WRITERS)("%s reads exact persisted audit, authenticated actor, target, timestamp and columns", async name => {
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    const value = decode(await invoke(name, f.args));
    const db = getDb().client;
    const audit = await db.auditLog.findUniqueOrThrow({ where: { id: value.receipt.auditId } });
    expect(await db.auditLog.count()).toBe(1);
    expect(audit).toMatchObject({ action: f.action, actorType: "AGENT", actorId: "receipt-fixture-actor", entityType: f.entity, entityId: value.id ?? ids.speaker });
    expect(new Date(value.receipt.at).getTime()).toBe(audit.createdAt.getTime());
    const stored = await snapshot();
    const rows = name === "unlink_speaker_from_session" ? [{ id: ids.speaker }] : name === "create_speaker" ? stored.speakers.filter(r => r.sessionId === ids.createSession) : [...stored.tracks, ...stored.venues, ...stored.rooms].filter(r => r.id === value.id);
    expect(rows).toHaveLength(name === "create_speaker" ? 2 : 1);
    expect(value.receipt).toEqual({ auditId: audit.id, tool: name, at: audit.createdAt.toISOString(), changed: rows.map(row => ({ entityType: f.entity, entityId: row.id, fields: f.fields })).sort((a, b) => a.entityId.localeCompare(b.entityId)) });
    if (["create_venue", "update_venue", "create_room", "update_room"].includes(name)) {
      const { principalType: _principal, ...diff } = audit.diff as Record<string, unknown>;
      expect(value.receipt.changed[0].fields).toEqual(Object.keys(diff).sort());
    }
    if (name === "update_venue") expect(stored.venues.find(row => row.id === ids.venue)?.website).toBeNull();
    if (name === "update_room") expect(stored.rooms.find(row => row.id === ids.room)?.avEquipment).toBeNull();
    if (name === "unlink_speaker_from_session") expect(await db.sessionSpeaker.findUnique({ where: { id: ids.speaker } })).toBeNull();
    if (name === "create_speaker") expect(audit.diff).toMatchObject({ created: { id: value.id, name: "New speaker" }, primaryRowCreated: { name: "Primary" } });
    expect(value).not.toHaveProperty("postCommitWarnings");
    for (const secret of [...PRIVATE_VALUES, "private-account", "privateNestedKey"]) expect(JSON.stringify([value.receipt, value.postCommitWarnings, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain(secret);
  });
  it.each(["venue", "room"] as const)("%s mixed patches omit unchanged PostgreSQL columns from audit and receipt", async entity => {
    const id = ids[entity];
    const value = decode(await invoke(`update_${entity}`, { id, name: entity === "venue" ? "Venue" : "Room", ...(entity === "venue" ? { city: "Changed" } : { notes: "Changed" }), confirm: true }));
    const field = entity === "venue" ? "city" : "notes";
    expect(value.receipt.changed).toEqual([{ entityType: entity, entityId: id, fields: [field] }]);
    const audit = await getDb().client.auditLog.findUniqueOrThrow({ where: { id: value.receipt.auditId } });
    expect(Object.keys(audit.diff as object).sort()).toEqual([field, "principalType"].sort());
    const stored = await snapshot();
    expect(entity === "venue" ? stored.venues[0].city : stored.rooms[0].notes).toBe("Changed");
  });
  it.each(SEVEN_WRITERS)("%s previews and authorization refusals leave PostgreSQL unchanged", async name => {
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!; const before = await snapshot();
    expect(decode(await invoke(name, { ...f.args, confirm: false, dryRun: true }))).not.toHaveProperty("receipt");
    expect((await invoke(name, f.args, null)).error).toBeDefined();
    expect(await snapshot()).toEqual(before);
  });
  it.each(SEVEN_WRITERS)("%s rolls back all business rows on real PostgreSQL audit rejection", async name => {
    const db = getDb().client; const before = await snapshot();
    await db.$executeRawUnsafe("CREATE OR REPLACE FUNCTION receipt_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-audit-sentinel'; END $$");
    await db.$executeRawUnsafe('CREATE TRIGGER receipt_reject_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION receipt_reject_audit()');
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    const response = await invoke(name, f.args);
    expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
    expect(await snapshot()).toEqual(before); expect(database.cache).not.toHaveBeenCalled();
    if (name === "create_track") expect(response.error?.message).toBe("Audit write failed");
    expect(JSON.stringify([response, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain("private-audit-sentinel");
  });
  it.each(SEVEN_WRITERS)("%s emits no receipt when PostgreSQL rejects the final commit", async name => {
    const db = getDb().client; const before = await snapshot();
    await db.$executeRawUnsafe("CREATE OR REPLACE FUNCTION receipt_reject_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-commit-sentinel provider-detail=private-provider-detail'; END $$");
    await db.$executeRawUnsafe('CREATE CONSTRAINT TRIGGER receipt_reject_audit AFTER INSERT ON "AuditLog" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION receipt_reject_commit()');
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    const response = await invoke(name, f.args);
    expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
    expect(await snapshot()).toEqual(before); expect(database.cache).not.toHaveBeenCalled();
    if (name === "create_track") expect(response.error?.message).toBe("Failed to create track");
    const published = JSON.stringify([response, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls]);
    for (const privateValue of ["private-commit-sentinel", "private-provider-detail", ...PRIVATE_VALUES]) expect(published).not.toContain(privateValue);
  });
  it.each(UNAUDITED_NOOPS)("%s no-op does not add a PostgreSQL audit or receipt", async name => {
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    decode(await invoke(name, f.args)); const before = await snapshot();
    expect(decode(await invoke(name, f.args))).not.toHaveProperty("receipt");
    expect(await snapshot()).toEqual(before);
  });
  it.each(SEVEN_WRITERS.flatMap(name => ["receipt", "postCommitWarnings"].map(fault => [name, fault] as const)))("%s rolls back PostgreSQL on reserved %s business keys", async (name, fault) => {
    const before = await snapshot(); database.fault = fault;
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    const response = await invoke(name, f.args);
    expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
    expect(await snapshot()).toEqual(before); expect(database.attempts).toBe(1); expect(database.cache).not.toHaveBeenCalled();
    expect(JSON.stringify(response)).not.toContain("private-format-sentinel");
  });
  it.each(SEVEN_WRITERS.flatMap(name => ["missing", "invalid-date", "non-date", "shaping", "serializer"].map(fault => [name, fault] as const)))("%s preserves durable PostgreSQL success on %s receipt failure", async (name, fault) => {
    database.fault = fault;
    const f = sevenWriterFixtures(ids).find(f => f.tool === name)!;
    const before = await snapshot(); const value = decode(await invoke(name, f.args));
    expect(value.postCommitWarnings).toEqual(["RECEIPT_UNAVAILABLE"]); expect(value).not.toHaveProperty("receipt");
    const stored = await snapshot(); expect(stored).not.toEqual(before); expect(stored.audits).toHaveLength(1);
    expect(stored.audits[0]).toMatchObject({ action: f.action, entityId: value.id ?? ids.speaker });
    if (name === "unlink_speaker_from_session") expect(stored.speakers.some(row => row.id === ids.speaker)).toBe(false);
    else expect([...stored.tracks, ...stored.speakers, ...stored.venues, ...stored.rooms].find(row => row.id === value.id)).toBeDefined();
    expect(database.attempts).toBe(1);
    expect(JSON.stringify([value, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain("private-format-sentinel");
    if ((UNAUDITED_NOOPS as readonly string[]).includes(name)) {
      database.fault = "missing"; const invalidations = database.cache.mock.calls.length;
      const repeat = decode(await invoke(name, f.args));
      expect(repeat).not.toHaveProperty("receipt"); expect(repeat).not.toHaveProperty("postCommitWarnings");
      expect(await snapshot()).toEqual(stored); expect(database.cache).toHaveBeenCalledTimes(invalidations);
    }
  });
  it("keeps the actual committed track and audit after cache failure", async () => {
    database.cache.mockImplementation(() => { throw new Error("private-cache-sentinel"); });
    const f = sevenWriterFixtures(ids)[0]; const value = decode(await invoke(f.tool, f.args));
    expect(value.postCommitWarnings).toEqual(["CACHE_INVALIDATION_FAILED"]);
    expect(await getDb().client.track.count()).toBe(1); expect(await getDb().client.auditLog.count()).toBe(1);
    expect((await getDb().client.track.findUniqueOrThrow({ where: { id: value.id } })).name).toBe("New track");
    expect((await getDb().client.auditLog.findUniqueOrThrow({ where: { id: value.receipt.auditId } })).entityId).toBe(value.id);
    expect(database.cache).toHaveBeenCalledTimes(1);
    const beforeRepeat = await snapshot();
    const repeat = decode(await invoke(f.tool, f.args));
    expect(repeat).not.toHaveProperty("receipt"); expect(repeat).not.toHaveProperty("postCommitWarnings");
    expect(await snapshot()).toEqual(beforeRepeat); expect(database.cache).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([value, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain("private-cache-sentinel");
  });
}, { runChild: createSetsidPostgresRunner() });
