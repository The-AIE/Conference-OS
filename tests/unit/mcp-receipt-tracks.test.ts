/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import type * as TrackWriteService from "@/lib/track-write-service";
import { Prisma } from "@prisma/client";
import { SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
const state = vi.hoisted(() => ({
  tracks: [] as Record<string, unknown>[], submissions: [] as Record<string, unknown>[], audits: [] as Record<string, unknown>[],
  commitError: null as unknown, wholeRowVisits: 0, rejectWholeRow: false, missingEvent: false, attempts: 0, auditAttempts: 0, auditConflict: "", failAudit: false, failCommit: false, retryCommit: false, retryToNoop: false, missingCapture: false, cache: vi.fn(),
}));
vi.mock("@/lib/track-write-service", async importOriginal => {
  const original = await importOriginal<typeof TrackWriteService>();
  return { ...original, createTrackRecord: (...args: Parameters<typeof original.createTrackRecord>) => {
    if (!state.missingCapture) return original.createTrackRecord(...args);
    // Simulate a service refactor that commits its audit but omits the returned audit outcome.
    const [eventId, input, options] = args;
    return original.createTrackRecord(eventId, input, { ...options, audit: async (tx, row) => { await tx.auditLog.create({
      data: { actorType: "AGENT", actorId: "actor", action: "MCP_CREATE_TRACK", entityType: "track", entityId: row.id },
    }); } });
  } };
});
vi.mock("next/cache", () => ({ revalidatePath: state.cache }));
vi.mock("@/lib/db", () => {
  const reads = {
    event: { findUnique: async () => state.missingEvent ? null : ({ slug: "event" }) },
    track: {
      findUnique: async () => ({ ...state.tracks[0], event: { slug: "event" } }),
      findMany: async () => state.tracks,
      findFirst: async () => state.tracks[0],
    },
  };
  return { prisma: { ...reads, $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
    state.attempts++;
    const before = structuredClone([state.tracks, state.submissions, state.audits]);
    try {
      const result = await work({ ...reads,
        track: { ...reads.track,
          create: async ({ data }: { data: object }) => { const row = { ...data, id: "new-track" }; state.tracks.push(row);
            if (state.rejectWholeRow) Object.defineProperty(row, "toJSON", { value() { state.wholeRowVisits++; throw new Error("whole row serialized inside transaction"); } });
            return row; },
          update: async ({ data }: { data: object }) => ({ ...Object.assign(state.tracks[0], data), event: { slug: "event" } }),
        },
        cfpSubmission: {
          findMany: async () => state.submissions,
          updateMany: async ({ data }: { data: object }) => { state.submissions.forEach(row => Object.assign(row, data)); return { count: state.submissions.length }; },
        },
        auditLog: { create: async ({ data }: { data: object }) => {
          state.auditAttempts++;
          if (state.auditConflict && state.auditAttempts === 1) {
            if (state.auditConflict === "prisma") throw new Prisma.PrismaClientKnownRequestError("private audit sentinel", { code: "P2034", clientVersion: "test" });
            throw Object.assign(new Error("private audit sentinel"), { cause: { code: "40001" } });
          }
          if (state.failAudit) throw new Error("private audit sentinel");
          const row = { ...data, id: `audit-attempt-${state.auditAttempts}`, createdAt: new Date("2026-12-01") };
          state.audits.push(row); return row;
        } },
      });
      if (state.commitError) throw state.commitError;
      if (state.failCommit) throw new Error("commit failed");
      if (state.retryCommit && state.attempts === 1) throw Object.assign(new Error("retry commit"), { code: "40001" });
      return result;
    } catch (error) {
      [state.tracks, state.submissions, state.audits] = before;
      if (state.retryToNoop && state.attempts === 1) state.tracks.push({ id: "concurrent-track", eventId: "event", name: "New" });
      throw error;
    }
  } } };
});
import { createTrackRecord } from "@/lib/track-write-service";
import { CREATE_TRACK_COLUMNS, readCreateTrack } from "@/lib/track-management";
import { MCP_TRACK_WRITE_TOOLS } from "@/lib/mcp-tools/handlers/tracks";
import { handleMcpRequest } from "@/lib/mcp-server";
import { appError } from "@/lib/errors";
const invoke = (name: string, args: object) => handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { keyId: "actor", eventId: "event", role: "event_admin", scopes: ["mcp"] });
const decode = (response: Awaited<ReturnType<typeof invoke>>) => {
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
};
beforeEach(() => { state.wholeRowVisits = 0; state.rejectWholeRow = false; state.commitError = null; state.missingEvent = false; state.tracks = [{ id: "track", name: "Old", eventId: "event" }]; state.submissions = [{ id: "cfp-z", trackPreference: "Old" }, { id: "cfp-a", trackPreference: "Old" }]; state.audits = []; state.attempts = 0; state.auditAttempts = 0; state.auditConflict = ""; state.failAudit = false; state.failCommit = false; state.retryCommit = false; state.retryToNoop = false; state.missingCapture = false; state.cache.mockReset(); });
it("returns only the successful create retry audit and persisted track", async () => {
  state.retryCommit = true;
  const result = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(result.receipt).toEqual({ auditId: "audit-attempt-2", tool: "create_track", at: "2026-12-01T00:00:00.000Z", changed: [
    { entityType: "track", entityId: "new-track", fields: ["description", "icon", "listed", "marketingDescription", "name", "orderIndex"] },
  ] });
  expect(state.attempts).toBe(2); expect(state.audits.map(row => row.id)).toEqual(["audit-attempt-2"]);
  expect(state.tracks.map(row => row.name)).toEqual(["Old", "New"]);
});
it("keeps a committed create and audit after swallowed cache failure, with one fixed warning", async () => {
  state.cache.mockImplementation(() => { throw new Error("private cache sentinel"); });
  const result = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(result).toMatchObject({ id: "new-track", created: true, postCommitWarnings: ["CACHE_INVALIDATION_FAILED"], receipt: { auditId: "audit-attempt-1", changed: [{ entityType: "track", entityId: "new-track", fields: ["description", "icon", "listed", "marketingDescription", "name", "orderIndex"] }] } });
  expect(state.tracks).toHaveLength(2); expect(state.audits).toHaveLength(1); expect(state.attempts).toBe(1); expect(state.cache).toHaveBeenCalledTimes(1);
});
it.each(["audit", "commit"])("returns no receipt and retains no transaction rows after %s failure", async failure => {
  const before = structuredClone([state.tracks, state.submissions, state.audits]);
  state.failAudit = failure === "audit"; state.failCommit = failure === "commit";
  expect((await invoke("create_track", { name: "New", confirm: true })).error?.message).toBe(failure === "audit" ? "Audit write failed" : "Failed to create track");
  expect([state.tracks, state.submissions, state.audits]).toEqual(before); expect(state.cache).not.toHaveBeenCalled(); expect(state.attempts).toBe(1);
});
it("preserves the exact create preview without a dryRun field and excludes duplicate/no-op receipts", async () => {
  expect(decode(await invoke("create_track", { name: "New" }))).toEqual({ name: "New", description: null, icon: null, listed: true, marketingDescription: null, orderIndex: 0, created: true });
  expect(decode(await invoke("create_track", { name: "Old", confirm: true }))).not.toHaveProperty("receipt");
  expect(state.audits).toEqual([]);
});

it.each(["prisma", "driver"])("preserves the %s audit-conflict retry through the production create path", async classifier => {
  state.auditConflict = classifier;
  const value = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(value.receipt.auditId).toBe("audit-attempt-2");
  expect(state.attempts).toBe(2); expect(state.auditAttempts).toBe(2);
  expect(state.audits.map(row => row.id)).toEqual(["audit-attempt-2"]);
  expect(state.tracks.map(row => row.name)).toEqual(["Old", "New"]);
});

it("returns a safe committed outcome when audit capture is missing, without duplicate writes or private errors", async () => {
  state.missingCapture = true;
  const value = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(value).toEqual({ id: "new-track", name: "New", description: null, icon: null, listed: true, marketingDescription: null, orderIndex: 0, created: true, postCommitWarnings: ["RECEIPT_UNAVAILABLE"] });
  expect(state.tracks.map(row => row.name)).toEqual(["Old", "New"]);
  expect(state.audits).toHaveLength(1); expect(state.auditAttempts).toBe(1);
  expect(state.cache.mock.calls).toEqual([["/"], ["/events/event"]]);
  const repeated = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(repeated).toMatchObject({ id: "new-track", created: false });
  expect(repeated).not.toHaveProperty("receipt"); expect(repeated).not.toHaveProperty("postCommitWarnings");
  expect(state.tracks).toHaveLength(2); expect(state.audits).toHaveLength(1); expect(state.auditAttempts).toBe(1);
  expect(state.cache).toHaveBeenCalledTimes(2);
});
it.each([[{ listed: false }, [["/"], ["/events/event"]]], [{ name: "Renamed" }, [["/"], ["/events/event", "layout"]]]])("retains update invalidation paths for %j", async (patch, paths) => {
  const value = decode(await invoke("update_track", { trackId: "track", ...patch }));
  expect(value).toMatchObject(patch); expect(value).not.toHaveProperty("receipt");
  expect(state.cache.mock.calls).toEqual(paths);
});
it("keeps update success when the shared invalidator fails", async () => {
  state.cache.mockImplementation(() => { throw new Error("private cache sentinel"); });
  const value = decode(await invoke("update_track", { trackId: "track", listed: false }));
  expect(value).toMatchObject({ id: "track", listed: false });
  expect(value).not.toHaveProperty("postCommitWarnings");
  expect(state.tracks[0].listed).toBe(false); expect(state.audits).toHaveLength(1);
});

it("uses one create-column contract for validation, tool inputs and receipt presentation", async () => {
  const input = { name: "New", description: "Detail", icon: null, marketingDescription: "Public", orderIndex: 3, listed: false };
  const columns = Object.keys(input).sort();
  expect(CREATE_TRACK_COLUMNS).toHaveLength(columns.length);
  expect([...CREATE_TRACK_COLUMNS].sort()).toEqual(columns);
  expect(Object.keys(readCreateTrack(input)).sort()).toEqual(columns);
  const tool = MCP_TRACK_WRITE_TOOLS.find(tool => tool.def.name === "create_track")!;
  expect(Object.keys(tool.def.inputSchema.properties!).filter(key => !["eventId", "dryRun", "confirm"].includes(key)).sort()).toEqual(columns);
  for (const key of columns) expect(() => readCreateTrack({ ...input, [key]: input[key as keyof typeof input] })).not.toThrow();
  for (const key of ["seedBatch", "internalField"]) expect(() => readCreateTrack({ ...input, [key]: "hidden" })).toThrow("Unknown create_track field(s)");
  const value = decode(await invoke("create_track", { ...input, eventId: "event", confirm: true }));
  expect(value.receipt.changed).toEqual([{ entityType: "track", entityId: "new-track", fields: columns }]);
  expect(JSON.stringify(value.receipt)).not.toMatch(/seedBatch|eventId/);
});

it("a retry ending in a no-op cannot return an earlier attempt's audit outcome", async () => {
  state.retryCommit = true; state.retryToNoop = true;
  const result = await createTrackRecord("event", { name: "New" }, { idempotent: true,
    audit: (tx, row) => tx.auditLog.create({ data: { actorType: "HUMAN", actorId: "actor", action: "CREATE_TRACK", entityType: "track", entityId: row.id } }),
  });
  expect(result).toEqual({ mutated: false, business: { row: { id: "concurrent-track", eventId: "event", name: "New" }, slug: "event", created: false } });
  expect(state.audits).toEqual([]); expect(state.auditAttempts).toBe(1); expect(state.attempts).toBe(2);
  expect(state.tracks.map(row => row.id)).toEqual(["track", "concurrent-track"]);
});

it("combines missing-outcome and cache warnings only on the first committed create", async () => {
  state.missingCapture = true;
  state.cache.mockImplementation(() => { throw new Error("private cache sentinel"); });
  const value = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(value).toEqual({ id: "new-track", name: "New", description: null, icon: null, listed: true, marketingDescription: null, orderIndex: 0, created: true, postCommitWarnings: ["CACHE_INVALIDATION_FAILED", "RECEIPT_UNAVAILABLE"] });
  const repeated = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(repeated).toMatchObject({ id: "new-track", created: false });
  expect(repeated).not.toHaveProperty("receipt"); expect(repeated).not.toHaveProperty("postCommitWarnings");
  expect(state.tracks).toHaveLength(2); expect(state.audits).toHaveLength(1); expect(state.cache).toHaveBeenCalledTimes(1);
});

it.each(["error", "prisma", "non-error"])("sanitizes unexpected %s commit errors without retaining rows or exposing provider details", async kind => {
  const detail = "private-commit-sentinel provider-detail=private-provider-detail";
  state.commitError = kind === "prisma" ? new Prisma.PrismaClientKnownRequestError(detail, { code: "P2028", clientVersion: "private-provider-detail" })
    : kind === "error" ? new Error(detail) : { message: detail, cause: { detail } };
  const before = structuredClone([state.tracks, state.audits]);
  const response = await invoke("create_track", { name: "New", confirm: true });
  expect(response.error).toEqual({ code: -32000, message: "Failed to create track" });
  expect(response.result).toBeUndefined();
  expect(JSON.stringify(response)).not.toContain("private-");
  expect([state.tracks, state.audits]).toEqual(before);
  expect(state.cache).not.toHaveBeenCalled(); expect(state.attempts).toBe(1);
});
it("preserves the deliberate missing-event and exhausted-conflict business errors", async () => {
  state.missingEvent = true;
  expect((await invoke("create_track", { name: "New", confirm: true })).error?.message).toBe("Event not found");
  expect(state.audits).toEqual([]); expect(state.tracks).toHaveLength(1);
  state.missingEvent = false; state.attempts = 0;
  state.commitError = Object.assign(new Error("private-provider-detail"), { code: "40001" });
  expect((await invoke("create_track", { name: "New", confirm: true })).error?.message).toBe(SERIALIZABLE_CONFLICT.error);
  expect(state.attempts).toBe(3); expect(state.audits).toEqual([]); expect(state.tracks).toHaveLength(1);
  expect(state.cache).not.toHaveBeenCalled();
});
it("preserves typed exhausted conflicts and registry errors without provider details", async () => {
  state.commitError = Object.assign(new Error("private-provider-detail"), { code: "40001" });
  const conflict = await invoke("create_track", { name: "New", confirm: true });
  expect(conflict.error).toEqual({ code: -32000, message: SERIALIZABLE_CONFLICT.error, data: { code: "ERR_API_006", status: 409 } });
  expect(state.attempts).toBe(3); expect(state.audits).toEqual([]); expect(state.tracks).toHaveLength(1);
  state.commitError = appError("ERR_API_001", { message: "private-provider-detail", exposeMessage: false, cause: new Error("private-provider-detail") });
  const failure = await invoke("create_track", { name: "New", confirm: true });
  expect(failure.error).toEqual({ code: -32000, message: "Bad request", data: { code: "ERR_API_001", status: 422 } });
  expect(JSON.stringify(failure)).not.toContain("private-provider-detail");
  expect(state.audits).toEqual([]); expect(state.tracks).toHaveLength(1);
});
it("pins the shared track projection for new preview, persisted create and existing preview", async () => {
  const fields = { name: "New", description: "Detail", icon: null, marketingDescription: "Public", listed: false, orderIndex: 3 };
  expect(decode(await invoke("create_track", fields))).toEqual({ ...fields, created: true });
  const created = decode(await invoke("create_track", { ...fields, confirm: true }));
  const existing = decode(await invoke("create_track", fields));
  expect(created).toEqual({ ...fields, id: "new-track", created: true, receipt: created.receipt });
  expect(existing).toEqual({ ...fields, id: "new-track", created: false });
  expect(Object.keys(existing).sort()).toEqual([...Object.keys(fields), "id", "created"].sort());
  for (const key of Object.keys(fields)) {
    const missing = { ...existing }; delete missing[key];
    expect(missing).not.toEqual({ ...fields, id: "new-track", created: false });
  }
  expect({ ...existing, internalField: true }).not.toEqual({ ...fields, id: "new-track", created: false });
});

it("validates only projected track fields inside the serializable callback", async () => {
  state.rejectWholeRow = true;
  const value = decode(await invoke("create_track", { name: "New", confirm: true }));
  expect(value).toMatchObject({ name: "New", created: true, receipt: { auditId: "audit-attempt-1" } });
  expect(state.wholeRowVisits).toBe(0); expect(state.attempts).toBe(1);
  const repeat = await createTrackRecord("event", { name: "New" }, { idempotent: true, project: row => ({ id: row.id, name: row.name }) });
  expect(Object.isFrozen(repeat.business)).toBe(true); expect(Object.isFrozen(repeat.business.row)).toBe(true);
  expect(Object.isFrozen(state.tracks[1])).toBe(false); expect(state.wholeRowVisits).toBe(0);
  expect(state.tracks).toHaveLength(2); expect(state.audits).toHaveLength(1);
});
