/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { TRACK_ICON_TOKENS } from "../../../components/homepage/track-icon-tokens";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { auditLogCreateData, makeDef, reqStr, type ToolDescriptor } from "../_shared";
import { readTrackPresentation, readTrackName, readCreateTrack, normalizeTrackName, TRACK_MARKETING_DESCRIPTION_MAX } from "../../track-management";
import { crmWriteIsDryRun } from "../../mcp-crm";
import { withSerializableRetry } from "../../prisma-retry";
import type { Prisma } from "@prisma/client";
export { TRACK_MARKETING_DESCRIPTION_MAX } from "../../track-management";

// Expose track presentation fields and listed through MCP because the organizer track modal leaves
// public presentation unchanged.

const TRACK_TOOL_SELECT = {
  id: true,
  name: true,
  icon: true,
  orderIndex: true,
  listed: true,
  marketingDescription: true,
} as const;

const UPDATE_TRACK_KEYS: ReadonlySet<string> = new Set([
  "trackId",
  "eventId",
  "name",
  "icon",
  "marketingDescription",
  "orderIndex",
  "listed",
]);

type TrackPatch = {
  name?: string;
  icon?: string | null;
  marketingDescription?: string | null;
  orderIndex?: number;
  listed?: boolean;
};

export async function listTracks(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  return prisma.track.findMany({
    where: { eventId: eventId ?? reqStr(params, "eventId") },
    // Same order as the homepage TRACKS loader (loadTracksData).
    orderBy: [{ orderIndex: "asc" }, { name: "asc" }, { id: "asc" }],
    select: TRACK_TOOL_SELECT,
  });
}

function readTrackPatch(params: Record<string, unknown>): TrackPatch {
  const unknown = Object.keys(params).filter((key) => !UPDATE_TRACK_KEYS.has(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown update_track field(s): ${unknown.join(", ")}`);
  }
  const patch: TrackPatch = readTrackPresentation(params);
  if ("name" in params) patch.name = readTrackName(params.name);
  if (Object.keys(patch).length === 0) throw new Error("No updatable track fields provided");
  return patch;
}

/** Best-effort ISR invalidation: `/` and the track's event page both render TRACKS. */
async function revalidateTrackPages(slug: string): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    revalidatePath(`/events/${slug}`);
  } catch {
    // ISR fallback covers it.
  }
}

export async function updateTrack(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const trackId = reqStr(params, "trackId");
  // Validate the whole input before any read, so bad input never probes rows.
  const patch = readTrackPatch(params);
  // Re-read the row and event predicate on every Serializable retry. Track and
  // audit writes must commit together before cache invalidation runs.
  const result = await withSerializableRetry(async tx => {
    const existing = await tx.track.findUnique({
      where: { id: trackId },
      select: { ...TRACK_TOOL_SELECT, eventId: true, event: { select: { slug: true } } },
    });
    if (!existing) throw new Error("Track not found");
    const { eventId: trackEventId, event, ...row } = existing;
    // Preserve both the key's scope and the router's resolved target. Caller
    // params.eventId never overrides either boundary.
    if (!eventInScope(ctx, trackEventId) || (eventId !== null && eventId !== trackEventId)) {
      throw new Error("Track is outside this API key's event scope");
    }
    if (patch.name === existing.name && Object.keys(patch).length === 1) {
      return { row, slug: event.slug, changed: false };
    }
    if (patch.name !== undefined && patch.name !== existing.name) {
      const normalizedName = normalizeTrackName(patch.name);
      const tracks = await tx.track.findMany({ where: { eventId: trackEventId }, select: { id: true, name: true } });
      if (tracks.some(track => track.id !== trackId && normalizeTrackName(track.name) === normalizedName)) {
        throw new Error("Track name already exists in this event");
      }
    }
    const updated = await tx.track.update({ where: { id: trackId }, data: patch, select: TRACK_TOOL_SELECT });
    const previous = Object.fromEntries(
      Object.keys(patch).map(key => [key, existing[key as keyof TrackPatch]])
    );
    await tx.auditLog.create({ data: auditLogCreateData(ctx, "MCP_UPDATE_TRACK", "track", trackId, {
      eventId: trackEventId, patch, previous,
    }) });
    return { row: updated, slug: event.slug, changed: true };
  }, { classifier: "driver" });
  if (result.changed) await revalidateTrackPages(result.slug);
  return result.row;
}


export async function createTrack(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const CREATE_TRACK_SELECT = { ...TRACK_TOOL_SELECT, description: true } as const;

  /** Find by the exact JavaScript normalization, including legacy padded names. */
  async function findNamedTrack(client: Pick<Prisma.TransactionClient, "track">, eventId: string, name: string) {
    const tracks = await client.track.findMany({ where: { eventId }, select: CREATE_TRACK_SELECT, orderBy: { id: "asc" } });
    return tracks.find(track => normalizeTrackName(track.name) === normalizeTrackName(name));
  }

  const data = readCreateTrack(params);
  // The router's resolved target is authoritative, never a caller fallback.
  if (!eventId?.trim()) throw new Error("eventId is required");
  if (!eventInScope(ctx, eventId) ||
      (params.eventId !== undefined && params.eventId !== eventId)) {
    throw new Error("eventId does not match this API key's event scope");
  }
  if (crmWriteIsDryRun(params)) {
    const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
    if (!event) throw new Error("Event not found");
    const existing = await findNamedTrack(prisma, eventId, data.name);
    return existing ? { ...existing, created: false } : { ...data, created: true };
  }
  // Predicate read and both writes share one Serializable attempt. A losing
  // concurrent attempt retries the read and returns the winner unchanged.
  const result = await withSerializableRetry(async tx => {
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { slug: true } });
    if (!event) throw new Error("Event not found");
    const existing = await findNamedTrack(tx, eventId, data.name);
    if (existing) return { row: existing, created: false, slug: event.slug };
    const row = await tx.track.create({ data: { ...data, eventId, seedBatch: null }, select: CREATE_TRACK_SELECT });
    await tx.auditLog.create({ data: auditLogCreateData(ctx, "MCP_CREATE_TRACK", "track", row.id, { eventId, ...data }) });
    return { row, created: true, slug: event.slug };
  }, { classifier: "driver" });
  if (result.created) await revalidateTrackPages(result.slug);
  return { ...result.row, created: result.created };
}

export const MCP_TRACK_WRITE_TOOLS: ToolDescriptor[] = [
  {
    tier: "event",
    write: true,
    handler: updateTrack,
    def: makeDef(
      "update_track",
      "Update a track's name and public presentation: icon, marketing description, display order, and whether it appears in the public track list. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          trackId: { type: "string", description: "The track ID (see list_tracks)" },
          name: { type: "string", description: "Trimmed name, 1-120 Unicode code points; unique within the event after trimming and en-US lowercasing" },
          eventId: { type: "string", description: "Optional for an event-scoped key; required for a system-wide key. Must be the track's event" },
          icon: { type: ["string", "null"], description: `One of: ${TRACK_ICON_TOKENS.join(", ")}; null clears` },
          marketingDescription: { type: ["string", "null"], description: `Public track blurb, trimmed, at most ${TRACK_MARKETING_DESCRIPTION_MAX} characters; blank or null clears` },
          orderIndex: { type: "integer", description: "Display order, 0-999; ties sort by name" },
          listed: { type: "boolean", description: "false keeps the track on the schedule but out of the public track list (e.g. keynotes)" },
        },
        required: ["trackId"],
      },
      "PATCH of name and presentation fields. Unknown keys and empty updates are rejected before any read. The track must belong to the caller's event (the event-scoped key's, or the eventId a system-wide key names). Name-only updates with the exact current trimmed spelling return unchanged without writes or revalidation; casing-only changes persist. A normalized clash with another track returns Track name already exists in this event. Returns id, name, icon, orderIndex, listed, marketingDescription. Atomically audits MCP_UPDATE_TRACK with the patch and previous values, then revalidates / and the track's event page. Requires event_admin or higher.",
      "event",
      true
    ),
  },
  {
    tier: "event",
    write: true,
    handler: createTrack,
    def: makeDef(
      "create_track",
      "Create an event track idempotently by trimmed, case-insensitive name. Defaults to dry run. Requires Event Administrator.",
      {
        type: "object",
        properties: {
          eventId: { type: "string", description: "Required for a system-wide key; must match an event-scoped key" },
          name: { type: "string", description: "Trimmed name, 1-120 Unicode code points; original spelling is stored" },
          description: { type: ["string", "null"], description: "Operational description; trimmed, blank or null clears" },
          icon: { type: ["string", "null"], description: `One of: ${TRACK_ICON_TOKENS.join(", ")}; defaults to null` },
          marketingDescription: { type: ["string", "null"], description: `Public blurb, at most ${TRACK_MARKETING_DESCRIPTION_MAX} Unicode code points; trimmed, blank or omitted becomes null` },
          orderIndex: { type: "integer", description: "Display order, 0-999; defaults to 0" },
          listed: { type: "boolean", description: "Include in public track lists; defaults to true" },
          dryRun: { type: "boolean", description: "Defaults to true; false commits" },
          confirm: { type: "boolean", description: "true commits, including when dryRun is true" },
        },
        required: ["name"],
      },
      "Default dry run returns prospective fields without an id. Matching names within the event return the existing row unchanged with created:false. Committed creates atomically write one Track and MCP_CREATE_TRACK audit, then revalidate / and the event page. Returns id only for persisted rows, name, description, icon, orderIndex, listed, marketingDescription, created; never seedBatch. Unknown fields are rejected.",
      "event",
      true
    ),
  },
];
