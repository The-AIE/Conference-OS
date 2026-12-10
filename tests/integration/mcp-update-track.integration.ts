/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { normalizeTrackName } from "@/lib/track-management";

const state = vi.hoisted(() => ({ client: undefined as unknown, revalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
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
      expect(responses.filter(response => response.error).map(response => response.error!.message)).toEqual(["Track name already exists in this event"]);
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
      expect(state.revalidate.mock.calls).toEqual([["/"], [`/events/${event.slug}`]]);
    } finally {
      clearTimeout(timer);
      release();
    }
  });

  it("rolls back a real rename when its audit insertion fails", async () => {
    const { db, event, first } = await fixture();
    const auditCount = await db.auditLog.count();
    let updated = false;
    state.client = db.$extends({ query: {
      track: { async update({ args, query }) { const row = await query(args); updated = true; return row; } },
      auditLog: { async create() { throw new Error("injected audit failure"); } },
    } });
    expect((await call(event.id, first.id, "Rollback")).error).toBeDefined();
    expect(updated).toBe(true);
    expect(await db.track.findUnique({ where: { id: first.id } })).toEqual(first);
    expect(await db.auditLog.count()).toBe(auditCount);
    expect(state.revalidate).not.toHaveBeenCalled();
  });

  it("keeps cross-event names reusable but refuses cross-event writes through the router", async () => {
    const { db, event, first } = await fixture();
    const foreign = await fixture();
    const before = await db.auditLog.count();
    expect((await call(event.id, foreign.first.id, "Stolen")).error?.message).toBe("Track is outside this API key's event scope");
    expect(await db.track.findUnique({ where: { id: foreign.first.id } })).toEqual(foreign.first);
    expect(await db.auditLog.count()).toBe(before);
    expect(state.revalidate).not.toHaveBeenCalled();
    result(await call(event.id, first.id, "Shared"));
    result(await call(foreign.event.id, foreign.first.id, " SHARED "));
    expect((await db.track.findUniqueOrThrow({ where: { id: first.id } })).name).toBe("Shared");
    expect((await db.track.findUniqueOrThrow({ where: { id: foreign.first.id } })).name).toBe("SHARED");
  });
}, { runChild: createSetsidPostgresRunner() });
