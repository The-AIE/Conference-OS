/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";
import { TRACK_ICON_TOKENS } from "@/components/homepage/track-icon-tokens";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  tracks: [] as Row[], audits: [] as Row[], committed: false,
  failAudit: false, revalidate: vi.fn(), rootWrite: vi.fn(), transactions: 0,
}));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("@/lib/db", () => {
  const select = (row: Row, fields?: Row) => fields ? Object.fromEntries(Object.keys(fields).map(key => [key, row[key]])) : row;
  const reads = {
    event: { findUnique: async ({ where }: { where: Row }) => where.id === "event-a" || where.id === "event-b" ? { id: where.id, slug: where.id } : null },
    track: { findMany: async ({ where, select: fields }: { where: Row; select: Row }) => state.tracks.filter(row => row.eventId === where.eventId).map(row => select(row, fields)) },
  };
  return { prisma: {
    ...reads,
    track: { ...reads.track, create: state.rootWrite },
    auditLog: { create: state.rootWrite },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.transactions++;
      const oldTracks = structuredClone(state.tracks);
      const oldAudits = structuredClone(state.audits);
      try {
        const result = await fn({
          ...reads,
          track: { ...reads.track, create: async ({ data, select: fields }: { data: Row; select: Row }) => {
            const row = { ...data, id: `track-${state.tracks.length + 1}` };
            state.tracks.push(row);
            return select(row, fields);
          } },
          auditLog: { create: async ({ data }: { data: Row }) => {
            if (state.failAudit) throw new Error("audit unavailable");
            state.audits.push(data);
            return { ...data, id: `audit-${state.audits.length}`, createdAt: new Date("2026-12-01") };
          } },
        });
        state.committed = true;
        return result;
      } catch (error) {
        state.tracks = oldTracks;
        state.audits = oldAudits;
        throw error;
      }
    },
  } };
});
import { handleMcpRequest, MCP_TOOLS, toProtocolTools } from "@/lib/mcp-server";
import { BY_NAME } from "@/lib/mcp-tools/registry";
import { crmWriteIsDryRun } from "@/lib/mcp-crm";

const ctx: McpAuthContext = { keyId: "test-principal", role: "event_admin", eventId: "event-a", scopes: ["mcp"] };
const system: McpAuthContext = { ...ctx, role: "cos_admin", eventId: null };
async function call(args: Row, principal = ctx) {
  return handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_track", arguments: args } }, principal);
}
async function success(args: Row, principal = ctx) {
  const response = await call(args, principal);
  expect(response.error).toBeUndefined();
  const content = (response.result as { content: { text: string }[] }).content;
  const { receipt: _receipt, postCommitWarnings: _warnings, ...business } = JSON.parse(content[0].text) as Row;
  // Preserve all existing business-result assertions; receipt behavior has its own stateful suite.
  return business;
}
function noWrites() {
  expect(state.tracks).toEqual([]);
  expect(state.audits).toEqual([]);
  expect(state.rootWrite).not.toHaveBeenCalled();
  expect(state.revalidate).not.toHaveBeenCalled();
}
beforeEach(() => {
  state.tracks = []; state.audits = []; state.committed = false;
  state.failAudit = false; state.transactions = 0;
  state.revalidate.mockReset(); state.rootWrite.mockReset();
});

describe("create_track production router (#104)", () => {
  it("appears in the registry, protocol and authorized tools/list only", async () => {
    expect(BY_NAME.has("create_track")).toBe(true);
    expect(BY_NAME.get("create_track")!.def).toMatchInlineSnapshot(`
      {
        "acl": {
          "access": "write",
          "minRole": "event_admin",
          "requiredPermission": "mcp",
        },
        "behaviorSummary": "Default dry run returns prospective fields without an id. Matching names within the event return the existing row unchanged with created:false. Committed creates atomically write one Track and MCP_CREATE_TRACK audit, then revalidate / and the event page. Returns id only for persisted rows, name, description, icon, orderIndex, listed, marketingDescription, created; never seedBatch. Unknown fields are rejected.",
        "description": "Create an event track idempotently by trimmed, case-insensitive name. Defaults to dry run. Requires Event Administrator.",
        "inputSchema": {
          "properties": {
            "confirm": {
              "description": "true commits, including when dryRun is true",
              "type": "boolean",
            },
            "description": {
              "description": "Operational description; trimmed, blank or null clears",
              "type": [
                "string",
                "null",
              ],
            },
            "dryRun": {
              "description": "Defaults to true; false commits",
              "type": "boolean",
            },
            "eventId": {
              "description": "Required for a system-wide key; must match an event-scoped key",
              "type": "string",
            },
            "icon": {
              "description": "One of: enterprise, users, builders, engineers, executives, governance, sovereignty, demo-theater, vector-memory, small-business, deep-thoughts, workshop; defaults to null",
              "type": [
                "string",
                "null",
              ],
            },
            "listed": {
              "description": "Include in public track lists; defaults to true",
              "type": "boolean",
            },
            "marketingDescription": {
              "description": "Public blurb, at most 600 Unicode code points; trimmed, blank or omitted becomes null",
              "type": [
                "string",
                "null",
              ],
            },
            "name": {
              "description": "NFC-normalized trimmed name, 1-120 Unicode code points; control/format characters are rejected",
              "type": "string",
            },
            "orderIndex": {
              "description": "Display order, 0-999; defaults to 0",
              "type": "integer",
            },
          },
          "required": [
            "name",
          ],
          "type": "object",
        },
        "name": "create_track",
      }
    `);
    expect(toProtocolTools(MCP_TOOLS).map(tool => tool.name)).toContain("create_track");
    for (const role of [null, "speaker_admin", "event_admin", "cos_admin"] as const) {
      const response = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { ...ctx, role });
      const names = (response.result as { tools: { name: string }[] }).tools.map(tool => tool.name);
      expect(names.includes("create_track")).toBe(role === "event_admin" || role === "cos_admin");
    }
    noWrites();
  });

  it.each([null, "speaker_admin"] as const)("refuses role %s through tools/call", async role => {
    expect((await call({ name: "Blocked", confirm: true }, { ...ctx, role })).error?.code).toBe(-32003);
    noWrites();
    expect(state.transactions).toBe(0);
  });

  it.each([
    [{ eventId: "event-b" }, ctx], [{}, system], [{ eventId: "" }, system],
    [{ eventId: "   " }, system], [{ eventId: "missing" }, system],
    [{ eventId: null }, ctx], [{ eventId: 123 }, ctx],
  ])("refuses invalid or foreign event input %j", async (args, principal) => {
    expect((await call({ name: "Blocked", confirm: true, ...args }, principal)).error).toBeDefined();
    noWrites();
  });

  it.each([
    { name: "" }, { name: "   " }, { name: "a".repeat(121) }, { name: "😀".repeat(121) },
    { name: null }, { name: 7 }, { icon: "unknown" }, { icon: 7 },
    { marketingDescription: "a".repeat(601) }, { marketingDescription: "😀".repeat(601) },
    { marketingDescription: 7 }, { description: 7 },
    { orderIndex: -1 }, { orderIndex: 1000 }, { orderIndex: 1.5 }, { orderIndex: "0" },
    { listed: "false" }, { color: "red" }, { roomId: "room" }, { sessionId: "session" },
    { sessions: [] }, { seedBatch: "seed" }, { surprise: true },
  ])("rejects invalid fields %j with zero writes", async args => {
    expect((await call({ name: "Blocked", confirm: true, ...args })).error).toBeDefined();
    noWrites();
  });


  it.each([
    [{ name: "" }, "name must be a trimmed string of 1 to 120 Unicode code points"],
    [{ description: 7 }, "description must be a string or null"],
    [{ marketingDescription: 7 }, "marketingDescription must be a string or null"],
    [{ marketingDescription: "😀".repeat(601) }, "marketingDescription must be at most 600 characters"],
    [{ orderIndex: -1 }, "orderIndex must be an integer from 0 to 999"],
    [{ listed: null }, "listed must be a boolean"],
    [{ icon: "bad" }, `icon must be null or one of: ${TRACK_ICON_TOKENS.join(", ")}`],
    [{ color: "red", roomId: "room" }, "Bad request"],
    [{ eventId: null }, "eventId does not match this API key's event scope"],
  ] as [Row, string][])("returns the documented validation error for %j", async (args, message) => {
    expect((await call({ name: "Invalid", confirm: true, ...args })).error?.message).toBe(message);
    noWrites();
  });

  it.each([
    { privateUnknownField: "private-value" },
    { roomId: "room", color: "red" },
    { color: "red", roomId: "room" },
  ])("classifies unknown fields structurally without echoing their names: %j", async fields => {
    const response = await call({ name: "Invalid", confirm: true, ...fields });
    expect(response.error).toEqual({ code: -32000, message: "Bad request", data: { code: "ERR_API_001", status: 422 } });
    expect(response.error?.message).not.toBe("Failed to create track");
    expect(response.result).toBeUndefined();
    for (const key of Object.keys(fields)) expect(JSON.stringify(response)).not.toContain(key);
    expect(JSON.stringify(response)).not.toContain("private-value");
    expect(state.transactions).toBe(0);
    noWrites();
  });

  it("refuses a missing router-resolved event rather than trusting arguments", async () => {
    const handler = BY_NAME.get("create_track")!.handler;
    await expect(handler({ name: "Invalid", eventId: "event-a", confirm: true }, system, null)).rejects.toThrow("eventId is required");
    await expect(handler({ name: "Invalid", confirm: true }, ctx, "event-b")).rejects.toThrow("eventId does not match this API key's event scope");
    expect((await call({ name: "Invalid", eventId: "missing", confirm: true }, system)).error?.message).toBe("Event not found");
    expect((await call({ name: "Invalid" }, { ...ctx, eventId: "missing" })).error?.message).toBe("Event not found");
    noWrites();
  });

  it("returns normalized prospective fields without an id and defaults to dry run", async () => {
    expect(await success({ name: "  New Track  ", description: "  ops  ", marketingDescription: "   " })).toEqual({
      name: "New Track", description: "ops", marketingDescription: null, icon: null, orderIndex: 0, listed: true, created: true,
    });
    noWrites();
    expect(state.transactions).toBe(0);
  });

  it.each([
    {}, { dryRun: true }, { confirm: false }, { confirm: true }, { dryRun: false },
    { confirm: true, dryRun: true }, { confirm: false, dryRun: false },
    { confirm: "true" }, { dryRun: "false" }, { confirm: "invalid", dryRun: "invalid" },
  ])("uses the shared CRM dry-run precedence exactly for %j", async flags => {
    const row = await success({ name: "Flags", ...flags });
    const dryRun = crmWriteIsDryRun(flags);
    expect(state.tracks).toHaveLength(dryRun ? 0 : 1);
    expect(state.audits).toHaveLength(dryRun ? 0 : 1);
    expect("id" in row).toBe(!dryRun);
  });

  it("commits trimmed original spelling and false listing with exactly one transactional audit", async () => {
    state.revalidate.mockImplementation(() => { expect(state.committed).toBe(true); });
    const row = await success({ name: "  MiXeD  ", description: "  internal  ", marketingDescription: " blurb ", listed: false, icon: "builders", orderIndex: 999, confirm: true });
    expect(row).toEqual({ id: "track-1", name: "MiXeD", description: "internal", marketingDescription: "blurb", listed: false, icon: "builders", orderIndex: 999, created: true });
    const { created, ...persisted } = row;
    expect(created).toBe(true);
    expect(state.tracks).toEqual([{ ...persisted, eventId: "event-a", seedBatch: null }]);
    expect(state.audits).toEqual([expect.objectContaining({ action: "MCP_CREATE_TRACK", entityType: "track", entityId: row.id, actorType: "AGENT", actorId: ctx.keyId })]);
    expect(state.transactions).toBe(1);
    expect(state.rootWrite).not.toHaveBeenCalled();
    expect(state.revalidate.mock.calls).toEqual([["/"], ["/events/event-a"]]);
  });

  it("returns persisted data unchanged for identical, case and whitespace variants in either mode", async () => {
    const first = await success({ name: "  MiXeD  ", listed: false, confirm: true });
    state.revalidate.mockClear();
    for (const name of ["MiXeD", "mixed", "  MIXED  "]) {
      for (const confirm of [false, true]) {
        expect(await success({ name, listed: true, icon: "builders", description: "replacement", confirm })).toEqual({ ...first, created: false });
      }
    }
    expect(state.tracks).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
    expect(state.revalidate).not.toHaveBeenCalled();
    expect(state.rootWrite).not.toHaveBeenCalled();
  });

  it("normalizes legacy padded names with en-US casing and keeps events independent", async () => {
    const first = await success({ name: "İ", confirm: true });
    state.tracks[0].name = "  İ  ";
    expect(await success({ name: " i̇ ", confirm: true })).toEqual({ ...first, name: "  İ  ", created: false });
    expect(await success({ name: "İ", eventId: "event-b", confirm: true }, system)).toMatchObject({ created: true });
    expect(state.tracks).toHaveLength(2);
    expect(state.audits).toHaveLength(2);
  });

  it("accepts astral boundaries and every shared icon token", async () => {
    for (const icon of [null, ...TRACK_ICON_TOKENS]) {
      expect(await success({ name: ` ${"😀".repeat(120)} `, marketingDescription: ` ${"😀".repeat(600)} `, icon })).toMatchObject({ name: "😀".repeat(120), marketingDescription: "😀".repeat(600), icon });
    }
    expect(await success({ name: "Blank", description: " \t ", marketingDescription: null })).toMatchObject({ description: null, marketingDescription: null });
    noWrites();
  });

  it("rolls back a failed audit and performs no revalidation", async () => {
    state.failAudit = true;
    expect((await call({ name: "Rollback", confirm: true })).error).toBeDefined();
    noWrites();
    expect(state.committed).toBe(false);
  });

  it("keeps the committed track and audit when revalidation fails", async () => {
    state.revalidate.mockImplementation(() => { throw new Error("cache unavailable"); });
    expect(await success({ name: "Durable", confirm: true })).toMatchObject({ created: true });
    expect(state.tracks).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
    expect(await success({ name: "durable", confirm: true })).toMatchObject({ created: false });
  });
});
