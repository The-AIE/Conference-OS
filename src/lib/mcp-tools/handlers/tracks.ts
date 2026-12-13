/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { TRACK_ICON_TOKENS } from "../../../components/homepage/track-icon-tokens";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { auditLogCreateData, makeDef, reqStr, type ToolDescriptor } from "../_shared";
import { receiptChanges, committedWrite, committedWithoutReceipt, type PostCommitWarning } from "../receipt";
import { SERIALIZABLE_CONFLICT } from "../../prisma-retry";
import { safeAuditWrite } from "../../services/audited-write";
import { readTrackPresentation, readTrackName, readCreateTrack, CREATE_TRACK_COLUMNS, TRACK_MARKETING_DESCRIPTION_MAX } from "../../track-management";
import { crmWriteIsDryRun } from "../../mcp-crm";
import { createTrackRecord, updateTrackRecord, findNamedTrack } from "../../track-write-service";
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
  if (params.name !== undefined) patch.name = readTrackName(params.name);
  if (Object.keys(patch).length === 0) throw new Error("No updatable track fields provided");
  return patch;
}

/** Best-effort ISR invalidation: `/` and the track's event page both render TRACKS. */
async function revalidateTrackPages(slug: string, renamed = false): Promise<boolean> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/");
    if (renamed) revalidatePath(`/events/${slug}`, "layout");
    else revalidatePath(`/events/${slug}`);
    return true;
  } catch {
    // The write committed; ISR fallback covers the optional cache failure.
    return false;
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
  const result = await updateTrackRecord(trackId, patch, {
    authorize(existing) {
      if (!eventInScope(ctx, existing.eventId) || (eventId !== null && eventId !== existing.eventId)) {
        throw new Error("Track is outside this API key's event scope");
      }
    },
    audit: (tx, row, changes, previous) => tx.auditLog.create({ data: auditLogCreateData(ctx, "MCP_UPDATE_TRACK", "track", trackId, {
      eventId: row.eventId, patch: changes, previous,
    }) }),
  });
  if (result.changed) await revalidateTrackPages(result.row.event.slug, result.renamed);
  const { id, name, icon, orderIndex, listed, marketingDescription } = result.row;
  return { id, name, icon, orderIndex, listed, marketingDescription };
}


export async function createTrack(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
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
    if (!existing) return { ...data, created: true };
    const { id, name, description, icon, orderIndex, listed, marketingDescription } = existing;
    return { id, name, description, icon, orderIndex, listed, marketingDescription, created: false };
  }
  const { business: result, outcome } = await createTrackRecord(eventId, data, {
    idempotent: true,
    audit: (tx, row) => safeAuditWrite(() => tx.auditLog.create({ data: auditLogCreateData(ctx, "MCP_CREATE_TRACK", "track", row.id, { eventId, ...data }) })),
  }).catch((error: unknown) => {
    // Commit can reject after the callback returns. Expose only fixed business messages;
    // discard provider metadata and causes after the service has exhausted its retries.
    const message = error instanceof Error && ["Event not found", "Track name already exists in this event", "Audit write failed", SERIALIZABLE_CONFLICT.error].includes(error.message)
      ? error.message : "Failed to create track";
    throw new Error(message);
  });
  const warnings: PostCommitWarning[] = [];
  if (result.created && !await revalidateTrackPages(result.slug)) warnings.push("CACHE_INVALIDATION_FAILED");
  const { id, name, description, icon, orderIndex, listed, marketingDescription } = result.row;
  const business = { id, name, description, icon, orderIndex, listed, marketingDescription, created: result.created };
  if (!result.created) return business;
  if (!outcome) {
    // Never turn a committed write into a retryable error if the capture contract is violated.
    return committedWithoutReceipt(business, warnings);
  }
  return committedWrite(business, outcome.audit, receiptChanges(outcome.changed, CREATE_TRACK_COLUMNS), warnings);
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
          name: { type: "string", description: "NFC-normalized trimmed name, 1-120 Unicode code points, without control/format characters; canonical collisions use en-US lowercasing" },
          eventId: { type: "string", description: "Optional for an event-scoped key; required for a system-wide key. Must be the track's event" },
          icon: { type: ["string", "null"], description: `One of: ${TRACK_ICON_TOKENS.join(", ")}; null clears` },
          marketingDescription: { type: ["string", "null"], description: `Public track blurb, trimmed, at most ${TRACK_MARKETING_DESCRIPTION_MAX} characters; blank or null clears` },
          orderIndex: { type: "integer", description: "Display order, 0-999; ties sort by name" },
          listed: { type: "boolean", description: "false keeps the track on the schedule but out of the public track list (e.g. keynotes)" },
        },
        required: ["trackId"],
      },
      "PATCH of name and presentation fields. Unknown keys and empty updates are rejected before any read. The track must belong to the caller's event (the event-scoped key's, or the eventId a system-wide key names). Names are trimmed and NFC-normalized, contain 1-120 Unicode code points, and reject control/format characters. Unchanged fields are omitted; a full no-op writes, audits and invalidates nothing. Every name change, including casing/normalization-only changes, must not collide with another track after canonical normalization; collisions return Track name already exists in this event. Real renames atomically migrate CFP preferences resolving to the selected track under PostgreSQL case-insensitive matching and audit only changed before/after fields. Only renames use bounded Serializable retries; exhaustion returns the fixed retryable-conflict message. Successful renames revalidate / and the complete event subtree, including tracks, schedule, sessions, CFP and speak; presentation patches revalidate / and the event page. Returns id, name, icon, orderIndex, listed, marketingDescription. Requires event_admin or higher.",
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
          name: { type: "string", description: "NFC-normalized trimmed name, 1-120 Unicode code points; control/format characters are rejected" },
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
