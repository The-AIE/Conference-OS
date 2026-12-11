/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** #1983: list_tracks + update_track MCP tools. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
import type { McpAuthContext } from "@/lib/mcp-acl";

type TrackRow = {
  id: string;
  eventId: string;
  name: string;
  icon: string | null;
  orderIndex: number;
  listed: boolean;
  marketingDescription: string | null;
  description: string | null;
};

const EVENT_ID = "event-example-conf-2027";
const OTHER_EVENT_ID = "event-other";
const SLUGS: Record<string, string> = {
  [EVENT_ID]: "example-conf-2027",
  [OTHER_EVENT_ID]: "other-2027",
};

const { store, mocks } = vi.hoisted(() => ({
  store: { tracks: [] as TrackRow[], inTransaction: false },
  mocks: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    update: vi.fn(),
    auditLogCreate: vi.fn(),
    revalidatePath: vi.fn(),
    transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => {
  const root = (fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
    if (store.inTransaction) throw new Error("root client used inside transaction");
    return fn(...args);
  };
  return { prisma: {
    track: { findMany: root(mocks.findMany), findUnique: root(mocks.findUnique), update: root(mocks.update) },
    auditLog: { create: root(mocks.auditLogCreate) },
    $transaction: mocks.transaction,
  } };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import { loadTracksData } from "@/components/homepage/tracks";
import { TRACK_ICON_TOKENS } from "@/components/homepage/track-icon-tokens";
import { listTracks, updateTrack } from "../../src/lib/mcp-tools/handlers";
import { BY_NAME, toolsForRole } from "../../src/lib/mcp-tools/registry";

const scopedCtx: McpAuthContext = {
  keyId: "key_event_admin",
  eventId: EVENT_ID,
  scopes: ["mcp"],
  role: "event_admin",
};
const systemCtx: McpAuthContext = {
  keyId: "key_cos_admin",
  eventId: null,
  scopes: ["mcp"],
  role: "cos_admin",
};

const TOOL_SELECT = {
  id: true,
  name: true,
  icon: true,
  orderIndex: true,
  listed: true,
  marketingDescription: true,
};
const TOOL_ORDER = [{ orderIndex: "asc" }, { name: "asc" }, { id: "asc" }];

function pick(row: TrackRow, select?: Record<string, unknown>) {
  if (!select) return { ...row, event: { slug: SLUGS[row.eventId] } };
  return Object.fromEntries(
    Object.keys(select).map((key) => [
      key,
      key === "event" ? { slug: SLUGS[row.eventId] } : row[key as keyof TrackRow],
    ])
  );
}

function row(id: string): TrackRow {
  const found = store.tracks.find((track) => track.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return found;
}

function resetCalls() {
  for (const mock of Object.values(mocks)) mock.mockClear();
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  store.tracks = [
    { id: "track-keynote", eventId: EVENT_ID, name: "Keynote", icon: null, orderIndex: 0, listed: false, marketingDescription: null, description: "Ops only" },
    { id: "track-builders", eventId: EVENT_ID, name: "Builders", icon: "builders", orderIndex: 2, listed: true, marketingDescription: "Ship it.", description: null },
    { id: "track-agents", eventId: EVENT_ID, name: "Agents", icon: null, orderIndex: 2, listed: true, marketingDescription: null, description: null },
    { id: "track-foreign", eventId: OTHER_EVENT_ID, name: "Foreign", icon: null, orderIndex: 1, listed: true, marketingDescription: null, description: null },
  ];
  mocks.findMany.mockImplementation(
    async ({ where, select }: { where: Record<string, unknown>; select: Record<string, unknown> }) =>
      store.tracks
        .filter((track) =>
          Object.entries(where).every(([key, value]) => track[key as keyof TrackRow] === value)
        )
        .sort(
          (a, b) =>
            a.orderIndex - b.orderIndex || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
        )
        .map((track) => pick(track, select))
  );
  mocks.findUnique.mockImplementation(
    async ({ where, select }: { where: { id: string }; select: Record<string, unknown> }) => {
      const found = store.tracks.find((track) => track.id === where.id);
      return found ? pick(found, select) : null;
    }
  );
  mocks.update.mockImplementation(
    async ({ where, data, select }: { where: { id: string }; data: Partial<TrackRow>; select: Record<string, unknown> }) => {
      const target = row(where.id);
      Object.assign(target, data);
      return pick(target, select);
    }
  );
  mocks.auditLogCreate.mockResolvedValue({ id: "audit-1" });
  mocks.transaction.mockImplementation(async (fn, options) => {
    if (options) expect(options).toEqual({ isolationLevel: "Serializable" });
    store.inTransaction = true;
    const before = structuredClone(store.tracks);
    try {
      return await fn({
        track: { findMany: vi.fn(mocks.findMany), findUnique: vi.fn(mocks.findUnique), update: vi.fn(mocks.update) },
        cfpSubmission: { findMany: vi.fn().mockResolvedValue([]) },
        auditLog: { create: vi.fn(mocks.auditLogCreate) },
      });
    } catch (error) {
      store.tracks = before;
      throw error;
    } finally {
      store.inTransaction = false;
    }
  });
});

function expectNoWrite() {
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
}

async function expectRejected(
  params: Record<string, unknown>,
  message: string,
  ctx: McpAuthContext = scopedCtx,
  eventId: string | null = EVENT_ID
) {
  await expect(updateTrack(params, ctx, eventId)).rejects.toThrow(message);
  expectNoWrite();
}

describe("list_tracks (#1983)", () => {
  it("returns every track of the event, listed or not, with exactly the presentation fields, in homepage order", async () => {
    const rows = await listTracks({}, scopedCtx, EVENT_ID);

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID },
      orderBy: TOOL_ORDER,
      select: TOOL_SELECT,
    });
    expect(rows).toEqual([
      { id: "track-keynote", name: "Keynote", icon: null, orderIndex: 0, listed: false, marketingDescription: null },
      { id: "track-agents", name: "Agents", icon: null, orderIndex: 2, listed: true, marketingDescription: null },
      { id: "track-builders", name: "Builders", icon: "builders", orderIndex: 2, listed: true, marketingDescription: "Ship it." },
    ]);
  });

  it("orders exactly like the homepage TRACKS loader", async () => {
    await listTracks({}, scopedCtx, EVENT_ID);
    await loadTracksData({ orgId: "org-1", featuredEventId: EVENT_ID });
    expect(mocks.findMany.mock.calls[0][0].orderBy).toEqual(mocks.findMany.mock.calls[1][0].orderBy);
  });

  it("uses params.eventId only when the router resolved no event", async () => {
    await listTracks({ eventId: OTHER_EVENT_ID }, systemCtx, null);
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({ eventId: OTHER_EVENT_ID });
    await listTracks({ eventId: OTHER_EVENT_ID }, scopedCtx, EVENT_ID);
    expect(mocks.findMany.mock.calls[1][0].where).toEqual({ eventId: EVENT_ID });
    await expect(listTracks({}, systemCtx, null)).rejects.toThrow("Missing required parameter: eventId");
  });

  it("is a read-tier tool every key can list", () => {
    expect(BY_NAME.get("list_tracks")).toMatchObject({ tier: "read", write: false });
    expect(toolsForRole(null).map((tool) => tool.name)).toContain("list_tracks");
  });
});

describe("update_track (#1983)", () => {
  it("patches the four presentation fields, returns them, revalidates, and audits patch + previous", async () => {
    const result = await updateTrack(
      { trackId: "track-keynote", eventId: EVENT_ID, icon: "deep-thoughts", marketingDescription: "  Big ideas.  ", orderIndex: 999, listed: true },
      scopedCtx,
      EVENT_ID
    );

    const patch = { icon: "deep-thoughts", marketingDescription: "Big ideas.", orderIndex: 999, listed: true };
    expect(result).toEqual({ id: "track-keynote", name: "Keynote", ...patch });
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "track-keynote" }, data: patch, include: { event: { select: { slug: true } } } });
    expect(mocks.revalidatePath.mock.calls.map((call) => call[0])).toEqual(["/", "/events/example-conf-2027"]);
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({
      actorType: "API_KEY",
      actorId: "key_event_admin",
      action: "MCP_UPDATE_TRACK",
      entityType: "track",
      entityId: "track-keynote",
      diff: {
        eventId: EVENT_ID,
        patch,
        previous: { icon: null, marketingDescription: null, orderIndex: 0, listed: false },
      },
    });
  });

  it("unlists a track without touching the other fields", async () => {
    await updateTrack({ trackId: "track-builders", listed: false }, scopedCtx, EVENT_ID);
    expect(mocks.update.mock.calls[0][0].data).toEqual({ listed: false });
    expect(row("track-builders")).toMatchObject({ listed: false, icon: "builders", marketingDescription: "Ship it.", orderIndex: 2 });
  });

  it("accepts every approved icon token, including deep-thoughts and workshop", async () => {
    expect(TRACK_ICON_TOKENS).toEqual(expect.arrayContaining(["deep-thoughts", "workshop"]));
    for (const icon of TRACK_ICON_TOKENS) {
      await updateTrack({ trackId: "track-builders", icon }, scopedCtx, EVENT_ID);
    }
    expect(mocks.update.mock.calls.map((call) => call[0].data.icon)).toEqual([...TRACK_ICON_TOKENS]);
  });

  it.each([["rocket"], ["Workshop"], [" workshop"], [""], [42], [["workshop"]]])(
    "rejects icon %j before any read or write",
    async (icon) => {
      await expectRejected({ trackId: "track-builders", icon }, "icon must be null or one of: enterprise");
      expect(mocks.findUnique).not.toHaveBeenCalled();
    }
  );

  it("null clears icon and marketingDescription, and a blank description clears too", async () => {
    await updateTrack({ trackId: "track-builders", icon: null, marketingDescription: null }, scopedCtx, EVENT_ID);
    expect(mocks.update.mock.calls[0][0].data).toEqual({ icon: null, marketingDescription: null });
    expect(row("track-builders")).toMatchObject({ icon: null, marketingDescription: null });

    row("track-agents").marketingDescription = "Remove me";
    await updateTrack({ trackId: "track-agents", marketingDescription: "   " }, scopedCtx, EVENT_ID);
    expect(mocks.update.mock.calls[1][0].data).toEqual({ marketingDescription: null });
  });

  it("bounds marketingDescription at 600 characters after trimming", async () => {
    await updateTrack({ trackId: "track-builders", marketingDescription: ` ${"a".repeat(600)} ` }, scopedCtx, EVENT_ID);
    expect(mocks.update.mock.calls[0][0].data.marketingDescription).toBe("a".repeat(600));
    resetCalls();

    await expectRejected({ trackId: "track-builders", marketingDescription: "a".repeat(601) }, "at most 600 characters");
    await expectRejected({ trackId: "track-builders", marketingDescription: 7 }, "marketingDescription must be a string or null");
  });

  it("accepts orderIndex 0 through 999 and rejects anything else", async () => {
    await updateTrack({ trackId: "track-builders", orderIndex: 0 }, scopedCtx, EVENT_ID);
    await updateTrack({ trackId: "track-builders", orderIndex: 999 }, scopedCtx, EVENT_ID);
    expect(mocks.update.mock.calls.map((call) => call[0].data)).toEqual([{ orderIndex: 0 }, { orderIndex: 999 }]);
    resetCalls();

    for (const orderIndex of [-1, 1000, 1.5, "3", null, Number.NaN]) {
      await expectRejected({ trackId: "track-builders", orderIndex }, "orderIndex must be an integer from 0 to 999");
    }
  });

  it("rejects a non-boolean listed", async () => {
    for (const listed of ["false", 0, null]) {
      await expectRejected({ trackId: "track-builders", listed }, "listed must be a boolean");
    }
  });

  it("rejects an empty update before reading the track", async () => {
    await expectRejected({ trackId: "track-builders" }, "No updatable track fields provided");
    await expectRejected({ trackId: "track-builders", eventId: EVENT_ID, icon: undefined }, "No updatable track fields provided");
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("rejects unknown keys, even alongside valid ones", async () => {
    await expectRejected(
      { trackId: "track-builders", listed: false, color: "#fff", seedBatch: "x" },
      "Unknown update_track field(s): color, seedBatch"
    );
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("requires trackId and an existing track", async () => {
    await expectRejected({ listed: false }, "Missing required parameter: trackId");
    await expectRejected({ trackId: "track-missing", listed: false }, "Track not found");
  });

  it("an event-pinned key cannot reach another event's track", async () => {
    await expectRejected({ trackId: "track-foreign", listed: false }, "Track is outside this API key's event scope");
    // Holds even without the router's resolved eventId: the key's own scope decides.
    await expectRejected({ trackId: "track-foreign", listed: false }, "Track is outside this API key's event scope", scopedCtx, null);
    expect(row("track-foreign").listed).toBe(true);
  });

  it("a system-wide key is pinned to the eventId it named", async () => {
    await expectRejected(
      { trackId: "track-foreign", eventId: EVENT_ID, listed: false },
      "Track is outside this API key's event scope",
      systemCtx,
      EVENT_ID
    );
    expect(row("track-foreign").listed).toBe(true);

    await updateTrack({ trackId: "track-foreign", eventId: OTHER_EVENT_ID, listed: false }, systemCtx, OTHER_EVENT_ID);
    expect(row("track-foreign").listed).toBe(false);
    expect(mocks.revalidatePath.mock.calls.map((call) => call[0])).toEqual(["/", "/events/other-2027"]);
  });

  it("is registered at the Event Administrator tier with a schema matching the accepted keys", () => {
    const tool = BY_NAME.get("update_track");
    expect(tool).toMatchObject({ tier: "event", write: true });
    const schema = tool!.def.inputSchema;
    expect(schema.required).toEqual(["trackId"]);
    expect(Object.keys(schema.properties).sort()).toEqual(
      ["eventId", "icon", "listed", "marketingDescription", "name", "orderIndex", "trackId"]
    );
    expect(schema.properties.icon?.type).toEqual(["string", "null"]);
    expect(schema.properties.marketingDescription?.type).toEqual(["string", "null"]);
    expect(schema.properties.orderIndex?.type).toBe("integer");
    expect(schema.properties.listed?.type).toBe("boolean");
    for (const token of TRACK_ICON_TOKENS) {
      expect(schema.properties.icon?.description).toContain(token);
    }
    expect(toolsForRole(null).map((t) => t.name)).not.toContain("update_track");
    expect(toolsForRole("speaker_admin").map((t) => t.name)).not.toContain("update_track");
    expect(toolsForRole("event_admin").map((t) => t.name)).toContain("update_track");
  });
});


describe("create_track registry (#104)", () => {
  it("registers an event-tier write with update_track's ACL and only create fields", () => {
    const tool = BY_NAME.get("create_track");
    expect(tool).toMatchObject({ tier: "event", write: true });
    expect(tool?.def.acl).toEqual(BY_NAME.get("update_track")?.def.acl);
    expect(tool?.def.inputSchema.required).toEqual(["name"]);
    expect(Object.keys(tool!.def.inputSchema.properties).sort()).toEqual([
      "confirm", "description", "dryRun", "eventId", "icon", "listed",
      "marketingDescription", "name", "orderIndex",
    ]);
  });

  it("preserves update_track's UTF-16 marketing limit and accepts name", async () => {
    await expectRejected({ trackId: "track-builders", marketingDescription: "😀".repeat(301) }, "at most 600 characters");
    expect(await updateTrack({ trackId: "track-builders", name: "Renamed" }, scopedCtx, EVENT_ID)).toMatchObject({ name: "Renamed" });
  });
});

describe("update_track renames (#105)", () => {
  it("publishes the exact rename contract in the tool definition", () => {
    const tool = BY_NAME.get("update_track")!.def;
    expect(tool.description).toBe("Update a track's name and public presentation: icon, marketing description, display order, and whether it appears in the public track list. Requires Event Administrator.");
    expect(tool.inputSchema.properties.name).toEqual({ type: "string", description: "NFC-normalized trimmed name, 1-120 Unicode code points, without control/format characters; canonical collisions use en-US lowercasing" });
    expect(tool.behaviorSummary).toBe("PATCH of name and presentation fields. Unknown keys and empty updates are rejected before any read. The track must belong to the caller's event (the event-scoped key's, or the eventId a system-wide key names). Names are trimmed and NFC-normalized, contain 1-120 Unicode code points, and reject control/format characters. Unchanged fields are omitted; a full no-op writes, audits and invalidates nothing. Every name change, including casing/normalization-only changes, must not collide with another track after canonical normalization; collisions return Track name already exists in this event. Real renames atomically migrate CFP preferences resolving to the selected track under PostgreSQL case-insensitive matching and audit only changed before/after fields. Only renames use bounded Serializable retries; exhaustion returns the fixed retryable-conflict message. Successful renames revalidate / and the complete event subtree, including tracks, schedule, sessions, CFP and speak; presentation patches revalidate / and the event page. Returns id, name, icon, orderIndex, listed, marketingDescription. Requires event_admin or higher.");
  });

  it.each(["X", "a".repeat(120), "😀".repeat(120)])("persists a trimmed boundary name %s", async name => {
    const before = { ...row("track-builders") };
    const result = await updateTrack({ trackId: before.id, name: ` ${name} ` }, scopedCtx, EVENT_ID);
    expect(result).toEqual(pick({ ...before, name }, TOOL_SELECT));
    expect(row(before.id)).toEqual({ ...before, name });
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({
      action: "MCP_UPDATE_TRACK", entityId: before.id,
      diff: { eventId: EVENT_ID, previous: { name: "Builders" }, patch: { name } },
    });
  });

  it.each(["", " \t\n ", "a".repeat(121), "😀".repeat(121), null, 1])("rejects invalid name %j before any database access", async name => {
    const before = structuredClone(store.tracks);
    await expectRejected({ trackId: "track-builders", name }, "name must be a trimmed string of 1 to 120 Unicode code points");
    expect(store.tracks).toEqual(before);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("refuses a normalized same-event collision and preserves the whole row", async () => {
    row("track-agents").name = " İ ";
    const before = structuredClone(store.tracks);
    await expectRejected({ trackId: "track-builders", name: " i̇ ", listed: false }, "Track name already exists in this event");
    expect(store.tracks).toEqual(before);
  });

  it("persists a casing-only rename with exactly one before/after audit", async () => {
    expect(await updateTrack({ trackId: "track-builders", name: " BUILDERS " }, scopedCtx, EVENT_ID)).toEqual(pick(row("track-builders"), TOOL_SELECT));
    expect(row("track-builders").name).toBe("BUILDERS");
    expect(mocks.auditLogCreate.mock.calls.map(call => call[0].data.diff)).toEqual([
      { eventId: EVENT_ID, principalType: "API_KEY", previous: { name: "Builders" }, patch: { name: "BUILDERS" } },
    ]);
  });

  it("returns an exact trimmed no-op unchanged without writes, audit or revalidation", async () => {
    const before = { ...row("track-builders") };
    expect(await updateTrack({ trackId: before.id, name: " Builders " }, scopedCtx, EVENT_ID)).toEqual(pick(before, TOOL_SELECT));
    expect(row(before.id)).toEqual(before);
    expectNoWrite();
  });

  it("applies other fields with an unchanged name despite a pre-existing case-colliding track", async () => {
    row("track-agents").name = "builders";

    await updateTrack({ trackId: "track-builders", name: "Builders", listed: false }, scopedCtx, EVENT_ID);

    expect(row("track-builders")).toMatchObject({ name: "Builders", listed: false });
    expect(row("track-agents").name).toBe("builders");
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
  });

  it("allows another event's normalized name without touching that event", async () => {
    const foreign = { ...row("track-foreign") };
    await updateTrack({ trackId: "track-builders", name: " FOREIGN " }, scopedCtx, EVENT_ID);
    expect(row("track-builders").name).toBe("FOREIGN");
    expect(row("track-foreign")).toEqual(foreign);
  });

  it.each([scopedCtx, systemCtx])("refuses a foreign track under resolved event scope for $role", async ctx => {
    const before = structuredClone(store.tracks);
    await expectRejected({ trackId: "track-foreign", eventId: OTHER_EVENT_ID, name: "Stolen" }, "Track is outside this API key's event scope", ctx, EVENT_ID);
    expect(store.tracks).toEqual(before);
  });

  it("keeps an event key pinned even without the router event", async () => {
    await expectRejected({ trackId: "track-foreign", name: "Stolen" }, "Track is outside this API key's event scope", scopedCtx, null);
    expect(row("track-foreign").name).toBe("Foreign");
  });

  it("rolls back the rename on audit failure without revalidation", async () => {
    const before = structuredClone(store.tracks);
    mocks.auditLogCreate.mockRejectedValue(new Error("injected audit failure"));
    await expect(updateTrack({ trackId: "track-builders", name: "Rollback" }, scopedCtx, EVENT_ID)).rejects.toThrow("injected audit failure");
    expect(store.tracks).toEqual(before);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("exhausts the bounded serialization retries without changing the row", async () => {
    const before = structuredClone(store.tracks);
    const conflict = Object.assign(new Error("injected serialization conflict"), { code: "40001" });
    mocks.transaction.mockRejectedValue(conflict);
    await expect(updateTrack({ trackId: "track-builders", name: "Retry" }, scopedCtx, EVENT_ID)).rejects.toThrow(SERIALIZABLE_CONFLICT.error);
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
    expect(store.tracks).toEqual(before);
    expectNoWrite();
  });
});


describe("merge-captain rename regressions (#105)", () => {
  it("treats explicit undefined name as absent without other fields", async () => {
    await expectRejected({ trackId: "track-builders", name: undefined }, "No updatable track fields provided");
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
  it("treats explicit undefined name as absent beside a presentation patch", async () => {
    await updateTrack({ trackId: "track-builders", name: undefined, listed: false }, scopedCtx, EVENT_ID);
    expect(row("track-builders").listed).toBe(false);
  });
  it("omits unchanged name and fields from writes and audit on the ordinary transaction path", async () => {
    await updateTrack({ trackId: "track-builders", name: "Builders", icon: "builders", listed: false }, scopedCtx, EVENT_ID);
    expect(mocks.update.mock.calls[0][0].data).toEqual({ listed: false });
    expect(mocks.auditLogCreate.mock.calls[0][0].data.diff).toEqual({ eventId: EVENT_ID, principalType: "API_KEY", patch: { listed: false }, previous: { listed: true } });
    expect(mocks.transaction.mock.calls[0][1]).toBeUndefined();
  });
  it("returns a full-object no-op without transaction writes audit or cache invalidation", async () => {
    await updateTrack({ trackId: "track-builders", name: "Builders", icon: "builders", orderIndex: 2, listed: true, marketingDescription: "Ship it." }, scopedCtx, EVENT_ID);
    expectNoWrite();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it("rejects legacy duplicate recasing as well as a genuine collision", async () => {
    row("track-agents").name = "builders";
    await expectRejected({ trackId: "track-builders", name: "BUILDERS" }, "Track name already exists in this event");
    expect(row("track-builders").name).toBe("Builders");
    resetCalls();
    await expectRejected({ trackId: "track-keynote", name: "builders" }, "Track name already exists in this event");
  });
  it("uses Serializable only for real renames and invalidates every event descendant", async () => {
    await updateTrack({ trackId: "track-builders", name: "New" }, scopedCtx, EVENT_ID);
    expect(mocks.transaction.mock.calls[0][1]).toEqual({ isolationLevel: "Serializable" });
    // layout invalidation includes tracks/index/detail, schedule/sessions and cfp/speak.
    expect(mocks.revalidatePath.mock.calls).toEqual([["/"], ["/events/example-conf-2027", "layout"]]);
  });
});


it("retries a rename once, re-reads through the transaction client, and emits one audit", async () => {
  mocks.transaction.mockRejectedValueOnce(Object.assign(new Error("driver detail"), { code: "40001" }));
  await updateTrack({ trackId: "track-builders", name: "Retried" }, scopedCtx, EVENT_ID);
  expect(mocks.transaction.mock.calls.map(call => call[1])).toEqual([{ isolationLevel: "Serializable" }, { isolationLevel: "Serializable" }]);
  expect(row("track-builders").name).toBe("Retried");
  expect(mocks.auditLogCreate).toHaveBeenCalledTimes(1);
});
it("scrubs retry exhaustion in the actual JSON-RPC response", async () => {
  const { handleMcpRequest } = await import("@/lib/mcp-server");
  mocks.transaction.mockRejectedValue(Object.assign(new Error("private driver detail"), { code: "40001" }));
  const response = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
    name: "update_track", arguments: { trackId: "track-builders", name: "Retry" },
  } }, scopedCtx);
  expect(response.error?.message).toBe(SERIALIZABLE_CONFLICT.error);
  expect(JSON.stringify(response)).not.toContain("private driver detail");
  expect(mocks.transaction).toHaveBeenCalledTimes(3);
  expectNoWrite();
});
