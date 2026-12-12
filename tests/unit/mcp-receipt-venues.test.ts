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
      if (state.fail === model) throw new Error("private audit sentinel");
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
