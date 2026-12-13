/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ rows: {} as Record<string, Record<string, unknown>[]>, fail: "", transactions: 0 }));
vi.mock("@/lib/db", () => {
  const client = (rows: typeof state.rows) => Object.fromEntries(["venue", "room", "auditLog"].map(model => [model, {
    findUnique: async ({ where }: { where: { id: string } }) => rows[model].find(row => row.id === where.id),
    findFirst: async ({ where }: { where: { id: string } }) => rows[model].find(row => row.id === where.id),
    create: async ({ data }: { data: object }) => {
      if (state.fail === model) throw Object.assign(new Prisma.PrismaClientKnownRequestError("private audit sentinel", { code: "P2000", clientVersion: "test", meta: { detail: "private audit sentinel" } }), { cause: new Error("private audit sentinel") });
      const row = { ...data, id: `stored-${model}-${rows[model].length}`, createdAt: new Date("2026-12-01") };
      rows[model].push(row); return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(rows[model].find(row => row.id === where.id)!, data),
  }]));
  return { prisma: new Proxy({}, { get: (_t, key) => key === "$transaction" ? async (work: (tx: unknown) => Promise<unknown>) => {
    state.transactions++;
    const pending = structuredClone(state.rows);
    const result = await work({ ...client(pending), $queryRaw: async () => [] });
    if (state.fail === "commit") throw new Error("commit failed");
    state.rows = pending; return result;
  } : client(state.rows)[key as string] }) };
});
import { Prisma } from "@prisma/client";
import { writeVenueEntity, updateVenue, updateRoom } from "@/lib/services/venues";
import { logError } from "@/lib/logger";
import { handleMcpRequest } from "@/lib/mcp-server";
const invoke = (name: string, args: object) => handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { confirm: true, ...args } } }, { keyId: "actor", eventId: null, role: "cos_admin", scopes: ["mcp"] });
const decode = (response: Awaited<ReturnType<typeof invoke>>) => {
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
};
beforeEach(() => { state.rows = { venue: [{ id: "venue", name: "Venue" }], room: [{ id: "room", venueId: "venue", name: "Room", capacity: null, softCapacity: null }], auditLog: [] }; state.fail = ""; state.transactions = 0; });
it.each([
  ["create_venue", { name: "New", address: "Street", city: "City", state: "State", zip: "12345" }, "venue", ["address", "city", "country", "name", "state", "zip"]],
  ["update_venue", { id: "venue", name: "New", website: null }, "venue", ["name", "website"]],
  ["create_room", { venueId: "venue", name: "New", roomType: "BREAKOUT", avEquipment: { secret: "private sentinel" } }, "room", ["accessibleEntrance", "avEquipment", "capacity", "isActive", "name", "roomType", "softCapacity", "venueId"]],
  ["update_room", { id: "room", notes: null, avEquipment: [] }, "room", ["avEquipment", "notes"]],
] as const)("captures %s persisted columns and IDs only after commit", async (tool, args, model, fields) => {
  const value = decode(await invoke(tool, args));
  const saved = state.rows[model].find(row => row.id === value.id);
  expect(saved).toBeDefined();
  expect(value.receipt).toEqual({ auditId: "stored-auditLog-0", tool, at: "2026-12-01T00:00:00.000Z", changed: [{ entityType: model, entityId: saved!.id, fields }] });
  expect(state.rows.auditLog[0]).toMatchObject({ actorId: "actor", actorType: "AGENT", entityId: saved!.id });
  expect(JSON.stringify(value.receipt)).not.toContain("private sentinel");
  expect(state.transactions).toBe(1);
});
it.each(["auditLog", "commit"])("rolls back business and audit rows with no receipt on %s failure", async failure => {
  const before = structuredClone(state.rows);
  state.fail = failure;
  expect(await invoke("update_room", { id: "room", name: "New" })).toEqual({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Failed to save room." } });
  expect(state.rows).toEqual(before);
  expect(state.transactions).toBe(1);
});
it("preserves audited-write eligibility without treating previews or exact no-ops as commits", async () => {
  const before = structuredClone(state.rows);
  expect(decode(await invoke("update_room", { id: "room", name: "Room" }))).not.toHaveProperty("receipt");
  expect(decode(await invoke("update_room", { id: "room", name: "New", confirm: false }))).toMatchObject({ dryRun: true });
  expect(state.rows).toEqual(before);
});

it.each([
  ["update_venue", { id: "venue", name: "Venue", city: "Changed" }, "venue", ["city"]],
  ["update_room", { id: "room", name: "Room", capacity: 20 }, "room", ["capacity"]],
] as const)("%s receipts match the audit diff when changed and unchanged keys are submitted", async (tool, args, model, fields) => {
  const value = decode(await invoke(tool, args));
  expect(value.receipt.changed).toEqual([{ entityType: model, entityId: model, fields }]);
  expect(Object.keys(state.rows.auditLog[0].diff as object)).toEqual([...fields, "principalType"]);
  expect(state.rows[model][0]).toMatchObject(args);
});
it("returns JSON-serializable business data to a non-MCP caller after commit", async () => {
  const { business: saved } = await writeVenueEntity("venue", false, { id: "venue", name: "Changed" }, false,
    id => ({ actorType: "HUMAN", actorId: "actor", action: "UPDATE_VENUE", entityType: "venue", entityId: id }));
  expect(JSON.parse(JSON.stringify(saved))).toEqual({ id: "venue", name: "Changed" });
  expect(state.rows.venue[0].name).toBe("Changed");
  expect(state.rows.auditLog).toHaveLength(1);
});
it.each(["venue", "room"] as const)("sanitizes organizer %s audit failures before callers can serialize or log them", async entity => {
  const before = structuredClone(state.rows);
  state.fail = "auditLog";
  const sink = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const failure = await (entity === "venue" ? updateVenue({ id: "venue", name: "Changed" }, "actor") : updateRoom({ id: "room", name: "Changed" }, "actor")).catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toBe("Audit write failed");
    expect(failure).not.toHaveProperty("meta"); expect(failure).not.toHaveProperty("cause");
    logError("Audit write failed", failure);
    expect(JSON.stringify([failure, failure.stack, sink.mock.calls])).not.toContain("private audit sentinel");
    expect(state.rows).toEqual(before);
  } finally { sink.mockRestore(); }
});

it.each([
  ["create_venue", { name: "New", address: "Street", city: "City", state: "State", zip: "12345", website: null }, "venue"],
  ["create_room", { venueId: "venue", name: "New", roomType: "BREAKOUT", notes: null }, "room"],
] as const)("%s receipt fields come from its committed create audit diff, including null writes", async (tool, args, model) => {
  const value = decode(await invoke(tool, args));
  const { principalType: _principal, ...diff } = state.rows.auditLog[0].diff as Record<string, unknown>;
  expect(value.receipt.changed).toEqual([{ entityType: model, entityId: value.id, fields: Object.keys(diff).sort() }]);
  expect(diff[model === "venue" ? "website" : "notes"]).toEqual({ before: null, after: null });
});
it("returns the committed venue audit alongside business data without callbacks or transport carriers", async () => {
  const result = await writeVenueEntity("venue", false, { id: "venue", name: "Changed" }, false,
    (id, diff) => ({ actorType: "HUMAN", actorId: "actor", action: "UPDATE_VENUE", entityType: "venue", entityId: id, diff: diff as Prisma.InputJsonObject }));
  expect(result).toEqual({ mutated: true, business: { id: "venue", name: "Changed" }, outcome: {
    audit: { id: "stored-auditLog-0", createdAt: new Date("2026-12-01") },
    changed: [{ entityType: "venue", entityId: "venue", data: { name: { before: "Venue", after: "Changed" } } }],
  } });
  expect(JSON.parse(JSON.stringify(result))).toMatchObject({ business: { name: "Changed" }, outcome: { audit: { createdAt: "2026-12-01T00:00:00.000Z" } } });
});

it.each(["venue", "room"] as const)("rejects a duplicate %s patch input before any write", async entity => {
  const before = structuredClone(state.rows);
  const response = await invoke(`update_${entity}`, { id: entity, name: "New", patch: { name: "Wrong" } });
  expect(response.error).toBeDefined(); expect(response.result).toBeUndefined();
  expect(state.rows).toEqual(before); expect(state.transactions).toBe(0);
});
it.each([
  ["create_venue", { name: "New", address: "Street", city: "City", state: "State", zip: "12345", website: null }, "venue", "website", "country", "USA"],
  ["create_room", { venueId: "venue", name: "New", roomType: "BREAKOUT", floor: null, notes: null }, "room", "notes", "accessibleEntrance", true],
] as const)("%s audits persisted defaults once and excludes unchanged explicit nulls", async (tool, args, model, absent, defaultField, defaultValue) => {
  const value = decode(await invoke(tool, args));
  expect(state.rows[model].find(row => row.id === value.id)).toMatchObject({ [defaultField]: defaultValue });
  expect(state.rows.auditLog).toHaveLength(1);
  const diff = state.rows.auditLog[0].diff as Record<string, unknown>;
  expect(diff[defaultField]).toEqual({ before: null, after: defaultValue });
  expect(diff).not.toHaveProperty(absent); expect(diff).not.toHaveProperty("floor");
  expect(value.receipt.changed[0].fields).toContain(defaultField);
  expect(value.receipt.changed[0].fields).not.toContain(absent);
  expect(value.receipt.changed[0].fields).not.toContain("floor");
});
