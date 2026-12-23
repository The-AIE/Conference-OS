/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";

const state = vi.hoisted(() => ({ client: undefined as unknown, revalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
import { handleMcpRequest } from "@/lib/mcp-server";

async function call(eventId: string, name: string) {
  return handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "create_track", arguments: { name, confirm: true, listed: false },
  } }, { keyId: "integration-principal", role: "event_admin", eventId, scopes: ["mcp"] });
}
function result(response: Awaited<ReturnType<typeof call>>) {
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text) as { id: string; name: string; created: boolean };
}

describeWithPostgres("MCP create_track PostgreSQL (#104)", getDb => {
  async function event() {
    return getDb().client.event.create({ data: {
      name: "Track create proof", slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
  }

  it("retries two overlapping real creates to one created and one existing outcome", async () => {
    const db = getDb().client;
    const target = await event();
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const firstReads: number[] = [];
    let wholeRowTraversals = 0;
    const rejectWholeRow = <T extends object>(row: T): T => Object.defineProperty(row, "toJSON", { value() {
      wholeRowTraversals++;
      throw new Error("Full track serialization inside transaction");
    } });
    const timer = setTimeout(release, 5_000);
    // Hold the first two real predicate reads until both see no match. This
    // proves overlap; it does not serialize the calls or fake database results.
    state.client = db.$extends({ query: { track: {
      async findMany({ args, query }) {
        const rows = await query(args);
        if (firstReads.length < 2) {
          firstReads.push(rows.length);
          if (firstReads.length === 2) release();
          await barrier;
          expect(firstReads).toEqual([0, 0]);
        }
        return rows.map(rejectWholeRow);
      },
      async create({ args, query }) { return rejectWholeRow(await query(args)); },
    } } });
    state.revalidate.mockReset();
    try {
      const responses = await Promise.all([call(target.id, "  Race Track  "), call(target.id, "rAcE tRaCk")]);
      const results = responses.map(result);
      expect(firstReads).toEqual([0, 0]);
      expect(results.map(row => row.created).sort()).toEqual([false, true]);
      expect(wholeRowTraversals).toBe(0);
      expect(new Set(results.map(row => row.id)).size).toBe(1);
      const rows = await db.track.findMany({ where: { eventId: target.id } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: results[0].id, seedBatch: null, listed: false, color: null, roomId: null });
      expect(rows[0].name.trim().toLocaleLowerCase("en-US")).toBe("race track");
      expect(await db.auditLog.findMany({ where: { action: "MCP_CREATE_TRACK", entityId: rows[0].id } })).toEqual([
        expect.objectContaining({ entityType: "track", actorType: "AGENT", actorId: "integration-principal" }),
      ]);
      expect(state.revalidate.mock.calls).toEqual([["/"], [`/events/${target.slug}`]]);
      expect(await call(target.id, " RACE TRACK ").then(result)).toMatchObject({ id: rows[0].id, created: false });
      expect(await db.track.count({ where: { eventId: target.id } })).toBe(1);
    } finally {
      clearTimeout(timer);
      release();
    }
  });

  it("rolls back a real inserted Track when its audit fails, then safely retries", async () => {
    const db = getDb().client;
    const target = await event();
    const before = await db.auditLog.count();
    let inserted = false;
    state.client = db.$extends({ query: {
      track: { async create({ args, query }) { const row = await query(args); inserted = true; return row; } },
      auditLog: { async create() { throw new Error("injected audit failure"); } },
    } });
    state.revalidate.mockReset();
    expect((await call(target.id, "Rollback")).error).toBeDefined();
    expect(inserted).toBe(true);
    expect(await db.track.count({ where: { eventId: target.id } })).toBe(0);
    expect(await db.auditLog.count()).toBe(before);
    expect(state.revalidate).not.toHaveBeenCalled();
    state.client = db;
    expect(result(await call(target.id, "Rollback"))).toMatchObject({ created: true });
    expect(await db.track.count({ where: { eventId: target.id } })).toBe(1);
    expect(await db.auditLog.count()).toBe(before + 1);
  });

  it("keeps both real committed rows when cache invalidation fails", async () => {
    const db = getDb().client;
    const target = await event();
    state.client = db;
    state.revalidate.mockReset().mockImplementation(() => { throw new Error("injected cache failure"); });
    const created = result(await call(target.id, "Durable"));
    expect(created.created).toBe(true);
    expect(await db.track.count({ where: { id: created.id, eventId: target.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "MCP_CREATE_TRACK", entityId: created.id } })).toBe(1);
    const { receipt, postCommitWarnings, ...business } = created as typeof created & { receipt: unknown; postCommitWarnings: unknown };
    expect(receipt).toMatchObject({ tool: "create_track", changed: [{ entityType: "track", entityId: created.id }] });
    expect(postCommitWarnings).toEqual(["CACHE_INVALIDATION_FAILED"]);
    expect(state.revalidate).toHaveBeenCalledTimes(1);
    expect(result(await call(target.id, "durable"))).toEqual({ ...business, created: false });
    expect(await db.track.count({ where: { eventId: target.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "MCP_CREATE_TRACK", entityId: created.id } })).toBe(1);
    expect(state.revalidate).toHaveBeenCalledTimes(1);
  });
}, { runChild: createSetsidPostgresRunner() });
