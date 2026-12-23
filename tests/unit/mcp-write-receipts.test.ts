/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { PRIVATE_TEXT, PRIVATE_VALUES, SEVEN_WRITERS, UNAUDITED_NOOPS, sevenWriterFixtures } from "../helpers/mcp-seven-writer-fixtures";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ rows: {} as Record<string, Row[]>, active: false, fail: "", auditAttempts: 0, commits: 0, attempts: 0, fault: "", traversals: 0, cache: vi.fn() }));
vi.mock("@/lib/services/audited-write", async importOriginal => {
  const original = await importOriginal<typeof import("@/lib/services/audited-write")>();
  return { ...original, auditedWriteResult: (...args: Parameters<typeof original.auditedWriteResult>) => {
    if (state.fault === "receipt" || state.fault === "postCommitWarnings") Object.assign(args[0] as object, { [state.fault]: "private-format-sentinel" });
    if (state.fault === "business-serializer") {
      let visits = 0;
      const business = args[0] as { row?: Record<string, unknown> };
      if (business.row) {
        const name = business.row.name; let reads = 0;
        business.row = Object.defineProperty({ ...business.row }, "name", { enumerable: true, get() {
          if (++reads > 1) throw new Error("private-format-sentinel"); return name;
        } });
      }
      Object.defineProperty(args[0], "toJSON", { value() {
        state.traversals++;
        if (++visits > 1) throw new Error("private-format-sentinel");
        return { ...(args[0] as object) };
      } });
    }
    return original.auditedWriteResult(...args);
  } };
});
vi.mock("next/cache", () => ({ revalidatePath: state.cache }));
vi.mock("@/lib/db", () => {
  const storedData = (data: Row) => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]));
  const client = (rows: typeof state.rows, root = false) => Object.fromEntries(["event", "track", "session", "sessionSpeaker", "venue", "room", "auditLog"].map(model => {
    const check = () => { if (root && state.active) throw new Error("Root client used inside transaction"); };
    const find = (where: Row) => rows[model].find(row => Object.entries(where).every(([key, value]) => row[key] === value));
    return [model, {
      findMany: async ({ where = {} }: { where?: Row }) => { check(); return rows[model].filter(row => Object.entries(where).every(([key, value]) => row[key] === value)); },
      findUnique: async ({ where }: { where: Row }) => { check(); const row = find(where); return model === "sessionSpeaker" && row ? { ...row, session: rows.session.find(s => s.id === row.sessionId) } : row; },
      findFirst: async ({ where }: { where: Row }) => { check(); return find(where); },
      create: async ({ data }: { data: Row }) => {
        check();
        if (model === "auditLog") { state.auditAttempts++; if (state.fail === "audit") throw new Error(PRIVATE_TEXT); }
        if (state.fail === "business" && model !== "auditLog") throw new Error("Business write failed");
        const row = { ...storedData(data), id: `stored-${model}-${rows[model].length}`, ...(model === "auditLog" ? { createdAt: new Date("2026-12-01") } : {}) };
        rows[model].push(row);
        if (model === "auditLog") {
          if (state.fault === "missing") return undefined;
          if (state.fault === "invalid-date") return { ...row, createdAt: new Date(NaN) };
          if (state.fault === "non-date") return { ...row, createdAt: "private-format-sentinel" };
        }
        return row;
      },
      update: async ({ where, data }: { where: Row; data: Row }) => { check(); if (state.fail === "business") throw new Error("Business write failed"); return Object.assign(find(where)!, storedData(data)); },
      delete: async ({ where }: { where: Row }) => { check(); if (state.fail === "business") throw new Error("Business write failed"); const row = find(where); rows[model] = rows[model].filter(r => r !== row); return row; },
    }];
  }));
  return { prisma: new Proxy({}, { get: (_target, key) => key === "$transaction" ? async (work: (tx: unknown) => Promise<unknown>) => {
    state.attempts++; const pending = structuredClone(state.rows); state.active = true;
    try {
      const result = await work({ ...client(pending), $queryRaw: async () => [], $executeRaw: async () => 0 });
      if (state.fail === "commit") throw new Error("Commit failed");
      state.rows = pending; state.commits++;
      if (state.fault === "serializer") (result as { outcome: { audit: { createdAt: Date } } }).outcome.audit.createdAt.toISOString = () => { throw new Error("private-format-sentinel"); };
      if (state.fault === "shaping") Object.defineProperty((result as { outcome: object }).outcome, "changed", { get() { throw new Error("private-format-sentinel"); } });
      return result;
    } finally { state.active = false; }
  } : client(state.rows, true)[key as string] }) };
});
import { appError } from "@/lib/errors";
import { handleMcpRequest } from "@/lib/mcp-server";
import { createTrackRecord } from "@/lib/track-write-service";
import { createSessionSpeaker } from "@/lib/session-speaker-service";
import type { ChangedRow } from "@/lib/services/audited-write";
import { BY_NAME } from "@/lib/mcp-tools/registry";
const ids = { event: "event-row", createSession: "create-session", unlinkSession: "unlink-session", speaker: "speaker-row", venue: "venue-row", room: "room-row" };
const fixtures = sevenWriterFixtures(ids);
const invoke = (name: string, args: object, role: "cos_admin" | "speaker_admin" | null = "cos_admin") => handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { keyId: "actor", principalType: "API_KEY", eventId: null, role, scopes: ["mcp"] });
const decode = (response: Awaited<ReturnType<typeof invoke>>) => { expect(response.error).toBeUndefined(); return JSON.parse((response.result as { content: { text: string }[] }).content[0].text); };
beforeEach(() => {
  state.rows = { event: [{ id: ids.event, slug: "fixture" }], track: [], session: [{ id: ids.createSession, eventId: ids.event, speakerName: "Primary", speakerClerkUserId: "private-account" }, { id: ids.unlinkSession, eventId: ids.event }], sessionSpeaker: [{ id: ids.speaker, sessionId: ids.unlinkSession, name: "Existing", displayOrder: 0 }], venue: [{ id: ids.venue, name: "Venue" }], room: [{ id: ids.room, venueId: ids.venue, name: "Room", capacity: null, softCapacity: null }], auditLog: [] };
  state.fault = ""; state.traversals = 0; state.attempts = 0; state.fail = ""; state.active = false; state.auditAttempts = 0; state.commits = 0; state.cache.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
it.each(UNAUDITED_NOOPS)("%s serializes business once and a repeat cannot duplicate durable state", async name => {
  state.fault = "business-serializer";
  const f = fixtures.find(f => f.tool === name)!;
  const first = decode(await invoke(name, f.args));
  expect(first.receipt.auditId).toBe(state.rows.auditLog[0].id);
  expect(state.traversals).toBe(1); expect(state.commits).toBe(1); expect(state.rows.auditLog).toHaveLength(1);
  const before = structuredClone(state.rows); const invalidations = state.cache.mock.calls.length;
  const repeated = decode(await invoke(name, f.args));
  expect(repeated).not.toHaveProperty("receipt"); expect(repeated).not.toHaveProperty("postCommitWarnings");
  expect(state.traversals).toBe(2); expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(1);
  expect(state.cache).toHaveBeenCalledTimes(invalidations);
});
it("executes an explicit seven-writer inventory without claiming registry-wide completeness", () => {
  expect(fixtures.map(f => f.tool)).toEqual(SEVEN_WRITERS);
  expect(new Set(fixtures.map(f => f.tool)).size).toBe(7);
  for (const name of SEVEN_WRITERS) expect(BY_NAME.get(name)).toMatchObject({ write: true, def: { acl: { access: "write" } } });
  expect(UNAUDITED_NOOPS).toEqual(["create_track", "create_speaker", "unlink_speaker_from_session", "update_venue", "update_room"]);
});
it.each(fixtures)("$tool emits exactly its persisted audit and business rows after commit", async f => {
  const value = decode(await invoke(f.tool, f.args));
  const audit = state.rows.auditLog[0];
  expect(state.auditAttempts).toBe(1); expect(state.commits).toBe(1); expect(state.rows.auditLog).toHaveLength(1);
  expect(audit).toMatchObject({ action: f.action, entityType: f.entity, actorType: "AGENT", actorId: "actor", entityId: value.id ?? ids.speaker });
  const model = f.entity === "session_speaker" ? "sessionSpeaker" : f.entity;
  const rows = f.tool === "unlink_speaker_from_session" ? [{ id: ids.speaker }] : f.tool === "create_speaker" ? state.rows.sessionSpeaker.filter(r => r.sessionId === ids.createSession) : state.rows[model].filter(r => r.id === value.id);
  expect(rows).toHaveLength(f.tool === "create_speaker" ? 2 : 1);
  expect(value.receipt).toEqual({ auditId: audit.id, tool: f.tool, at: "2026-12-01T00:00:00.000Z", changed: rows.map(r => ({ entityType: f.entity, entityId: r.id, fields: f.fields })).sort((a, b) => String(a.entityId).localeCompare(String(b.entityId))) });
  expect(value).not.toHaveProperty("postCommitWarnings");
  expect(JSON.stringify(value).match(/"auditId":/g)).toHaveLength(1);
  for (const secret of [...PRIVATE_VALUES, "private-account", "privateNestedKey"]) expect(JSON.stringify([value.receipt, value.postCommitWarnings, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain(secret);
  if (f.tool !== "unlink_speaker_from_session") expect(JSON.stringify(value)).toContain(PRIVATE_VALUES[0]);
});
it.each(fixtures)("$tool preview and authorization refusal retain no mutation or receipt", async f => {
  const before = structuredClone(state.rows);
  const preview = decode(await invoke(f.tool, { ...f.args, confirm: false, dryRun: true }));
  expect(preview).not.toHaveProperty("receipt"); expect(preview).not.toHaveProperty("postCommitWarnings");
  const refused = await invoke(f.tool, f.args, null);
  expect(refused.error).toBeDefined(); expect(refused.result).toBeUndefined();
  expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(0);
});
it.each(fixtures)("$tool excludes business, audit and commit failures and rolls back", async f => {
  const before = structuredClone(state.rows);
  for (const failure of ["business", "audit", "commit"]) {
    state.fail = failure;
    const response = await invoke(f.tool, f.args);
    expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
    expect(state.rows).toEqual(before); expect(state.commits).toBe(0);
    for (const secret of PRIVATE_VALUES) expect(JSON.stringify([response, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain(secret);
    if (failure === "audit" && f.tool === "create_track") expect(response.error?.message).toBe("Audit write failed");
  }
  expect(state.cache).not.toHaveBeenCalled();
});
it.each(UNAUDITED_NOOPS)("%s repeated successful no-op has no audit or receipt", async name => {
  const fixture = fixtures.find(f => f.tool === name)!;
  decode(await invoke(name, fixture.args));
  const before = structuredClone(state.rows); const audits = state.auditAttempts;
  expect(decode(await invoke(name, fixture.args))).not.toHaveProperty("receipt");
  expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(audits);
});
it("keeps create-track business fields and one committed receipt when cache invalidation fails", async () => {
  state.cache.mockImplementation(() => { throw new Error(PRIVATE_TEXT); });
  const fixture = fixtures[0]; const value = decode(await invoke(fixture.tool, fixture.args));
  expect(value).toMatchObject({ name: "New track", description: PRIVATE_TEXT, created: true, postCommitWarnings: ["CACHE_INVALIDATION_FAILED"] });
  expect(value.receipt.auditId).toBe(state.rows.auditLog[0].id); expect(state.rows.track[0].id).toBe(value.id);
  expect(state.auditAttempts).toBe(1); expect(state.commits).toBe(1); expect(state.cache).toHaveBeenCalledTimes(1);
  for (const secret of PRIVATE_VALUES) expect(JSON.stringify([value.receipt, value.postCommitWarnings, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain(secret);
});

it("pins the complete published receipt guidance", () => {
  expect(readFileSync("docs/user/using-agents.md", "utf8")).toContain('## Write receipts\nThe seven tools `create_track`, `create_speaker`, `unlink_speaker_from_session`,\n`create_venue`, `update_venue`, `create_room`, and `update_room` return a `receipt`\nafter their business mutation and audit transaction commit. It contains the stored\naudit ID, tool name, audit timestamp, and changed business-row IDs and allowlisted\ncolumn names, never field values. Previews, refusals, failures, and unchanged or\nalready-existing results have no receipt. Other tools do not yet provide this receipt.\nA track creation with `postCommitWarnings: ["CACHE_INVALIDATION_FAILED"]` committed,\nbut cache invalidation failed; do not repeat the mutation just to clear the warning.\nAny of these seven writers with `postCommitWarnings: ["RECEIPT_UNAVAILABLE"]` committed,\nbut its receipt could not be captured or formatted; do not repeat the mutation for a receipt.\nThese are the complete post-commit warning codes; each appears at most once, and both may appear together.\nA missing receipt on other tools does not prove that no rows were saved.\nUnexpected `create_track` transaction failures return `Failed to create track` without database or provider details.\n');
});

it.each(fixtures)("$tool invalid input has no business mutation or receipt", async f => {
  const before = structuredClone(state.rows);
  const invalid = f.tool === "unlink_speaker_from_session" ? { sessionSpeakerId: "" } : f.tool === "update_room" ? { capacity: -1 } : { name: "" };
  const response = await invoke(f.tool, { ...f.args, ...invalid });
  expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
  expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(0);
});
it.each([
  ["create_track", { eventId: "absent", name: "New", confirm: true }],
  ["create_speaker", { eventId: ids.event, sessionId: "absent", name: "New", dryRun: false }],
  ["update_venue", { id: "absent", name: "New", confirm: true }],
  ["create_room", { venueId: "absent", name: "New", roomType: "BREAKOUT", confirm: true }],
  ["update_room", { id: "absent", name: "New", confirm: true }],
] as const)("%s missing required target has no mutation or receipt", async (name, args) => {
  const before = structuredClone(state.rows);
  const response = await invoke(name, args);
  expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
  expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(0);
});

it("shared track and speaker services return JSON business data and neutral row changes", async () => {
  const trackChanges: ChangedRow[] = [];
  const trackResult = await createTrackRecord(ids.event, { name: "Neutral track" }, { audit: async (tx, row) => {
    return tx.auditLog.create({ data: { actorType: "HUMAN", actorId: "actor", action: "CREATE_TRACK", entityType: "track", entityId: row.id } });
  } });
  const { business: track, outcome: trackOutcome } = trackResult;
  trackChanges.push(...trackOutcome!.changed);
  expect(JSON.parse(JSON.stringify(track))).toEqual(track);
  expect(trackChanges).toEqual([{ entityType: "track", entityId: track.row.id, data: { name: "Neutral track", eventId: ids.event, seedBatch: null } }]);
  const speakerChanges: ChangedRow[] = [];
  const speakerResult = await createSessionSpeaker({ eventId: ids.event, sessionId: ids.createSession, source: { kind: "fields", name: "New speaker" }, dryRun: false,
    audit: async (tx, entityId) => {
      return tx.auditLog.create({ data: { actorType: "HUMAN", actorId: "actor", action: "CREATE_SPEAKER", entityType: "session_speaker", entityId } });
    },
  });
  const { business: speaker, outcome: speakerOutcome } = speakerResult;
  speakerChanges.push(...speakerOutcome!.changed);
  expect(JSON.parse(JSON.stringify(speaker))).toEqual(speaker);
  expect(speakerChanges.map(row => row.data)).toEqual(state.rows.sessionSpeaker.filter(row => row.sessionId === ids.createSession).map(({ id: _id, ...data }) => data));
  expect(speakerChanges).toHaveLength(2);
  expect(track).not.toHaveProperty("receipt"); expect(speaker).not.toHaveProperty("receipt");
  for (const [result, outcome, changed] of [[trackResult, trackOutcome, trackChanges], [speakerResult, speakerOutcome, speakerChanges]] as const) {
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(JSON.parse(JSON.stringify(result))).toEqual({ mutated: true, business: result.business, outcome: JSON.parse(JSON.stringify(outcome)) });
    const stored = state.rows.auditLog.find(row => row.id === outcome?.audit.id)!;
    expect(stored).toBeDefined();
    expect(outcome).toEqual({ audit: { id: stored.id, createdAt: stored.createdAt }, changed });
    expect(JSON.parse(JSON.stringify(outcome))).toEqual({ audit: { id: stored.id, createdAt: (stored.createdAt as Date).toISOString() }, changed });
  }
  expect(state.rows.auditLog).toHaveLength(2);
});

it.each(fixtures)("$tool rejects reserved result keys before committing any business or audit row", async f => {
  const before = structuredClone(state.rows);
  for (const key of ["receipt", "postCommitWarnings"]) {
    state.fault = key;
    const response = await invoke(f.tool, f.args);
    expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
    expect(state.rows).toEqual(before); expect(state.commits).toBe(0);
    expect(JSON.stringify(response)).not.toContain("private-format-sentinel");
  }
  expect(state.attempts).toBe(2); expect(state.cache).not.toHaveBeenCalled();
});
it.each(fixtures)("$tool preserves committed success for missing, malformed and unformattable audit outcomes", async f => {
  for (const fault of ["missing", "invalid-date", "non-date", "shaping", "serializer"]) {
    const before = structuredClone(state.rows);
    state.fault = fault;
    const value = decode(await invoke(f.tool, f.args));
    expect(value.postCommitWarnings).toEqual(["RECEIPT_UNAVAILABLE"]); expect(value).not.toHaveProperty("receipt");
    expect(state.rows).not.toEqual(before); expect(state.rows.auditLog).toHaveLength(1);
    expect(state.rows.auditLog[0]).toMatchObject({ action: f.action, entityId: value.id ?? ids.speaker });
    expect(state.attempts).toBe(1); expect(state.commits).toBe(1); expect(state.auditAttempts).toBe(1);
    if (f.tool === "unlink_speaker_from_session") expect(state.rows.sessionSpeaker.some(row => row.id === ids.speaker)).toBe(false);
    else expect(state.rows[f.entity === "session_speaker" ? "sessionSpeaker" : f.entity].find(row => row.id === value.id)).toBeDefined();
    expect(JSON.stringify([value, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain("private-format-sentinel");
    state.rows = before; state.attempts = 0; state.commits = 0; state.auditAttempts = 0;
  }
});
it.each(UNAUDITED_NOOPS)("%s repeat after receipt and cache failures remains a warning-free no-op", async name => {
  state.fault = "non-date"; state.cache.mockImplementation(() => { throw new Error("private-format-sentinel"); });
  const f = fixtures.find(f => f.tool === name)!;
  const first = decode(await invoke(name, f.args));
  expect(first.postCommitWarnings).toEqual(name === "create_track" ? ["CACHE_INVALIDATION_FAILED", "RECEIPT_UNAVAILABLE"] : ["RECEIPT_UNAVAILABLE"]);
  const before = structuredClone(state.rows); const invalidations = state.cache.mock.calls.length;
  const repeated = decode(await invoke(name, f.args));
  expect(repeated).not.toHaveProperty("receipt"); expect(repeated).not.toHaveProperty("postCommitWarnings");
  expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(1); expect(state.cache).toHaveBeenCalledTimes(invalidations);
});

it.each(fixtures)("$tool preview never warns about missing audit outcomes", async f => {
  state.fault = "missing"; const before = structuredClone(state.rows);
  const preview = decode(await invoke(f.tool, { ...f.args, confirm: false, dryRun: true }));
  expect(preview).not.toHaveProperty("receipt"); expect(preview).not.toHaveProperty("postCommitWarnings");
  expect(state.rows).toEqual(before); expect(state.auditAttempts).toBe(0);
});
it.each(["create_track", "create_speaker", "update_venue", "future_writer"])("%s never exposes unknown provider errors at the transport boundary", async name => {
  const source = BY_NAME.get(name === "future_writer" ? "update_venue" : name)!;
  if (name === "future_writer") BY_NAME.set(name, { ...source, def: { ...source.def, name } });
  try {
    const handler = vi.spyOn(BY_NAME.get(name)!, "handler");
    const detail = "private-provider-detail private-person-sentinel";
    for (const failure of [new Error(detail), new Prisma.PrismaClientKnownRequestError(detail, { code: "P2028", clientVersion: detail }), { message: detail }, Object.defineProperty({}, "message", { get() { throw new Error(detail); } })]) {
      handler.mockRejectedValueOnce(failure);
      const response = await invoke(name, { eventId: ids.event });
      expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
      expect(JSON.stringify([response, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls])).not.toContain("private-");
      expect(state.rows.auditLog).toEqual([]); expect(state.commits).toBe(0);
    }
  } finally { if (name === "future_writer") BY_NAME.delete(name); }
});
it.each([
  ["budgetedCents must be an integer (private-provider-detail)", "Cents must be finite non-negative integer numbers; currency strings are not accepted"],
  ["body: Unsubstituted template tokens: private-provider-detail", "body: Unsubstituted template tokens cannot be published."],
  ["body: Unsubstituted template tokens: {{REFUND_DEADLINE}} private-provider-detail", "body: Unsubstituted template tokens: {{REFUND_DEADLINE}} requires a featured event refund deadline."],
  ["VALIDATION: private-provider-detail: Invalid field", "VALIDATION: Invalid field"],
])("pins safe public classification for %s", async (detail, message) => {
  vi.spyOn(BY_NAME.get("update_venue")!, "handler").mockRejectedValueOnce(appError("ERR_API_001", { message, cause: new Error(detail) }));
  expect((await invoke("update_venue", {})).error).toEqual({ code: -32000, message });
});
it("pins the transport error guidance", () => {
  expect(readFileSync("docs/user/using-agents.md", "utf8")).toContain("Tool-handler failures use fixed public messages. Registered business errors include\ntheir canonical code and status in `error.data`; provider details are omitted.");
});
