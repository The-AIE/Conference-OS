/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { isTrackIconToken, TRACK_ICON_TOKENS } from "../../../components/homepage/track-icon-tokens";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { audit, reqStr } from "../_shared";

// ── Tracks (#1983) ──
// The organizer track modal deliberately leaves the public presentation
// fields alone (#1826); these tools are the API path for them plus `listed`.

const TRACK_TOOL_SELECT = {
  id: true,
  name: true,
  icon: true,
  orderIndex: true,
  listed: true,
  marketingDescription: true,
} as const;

export const TRACK_MARKETING_DESCRIPTION_MAX = 600;
const TRACK_ORDER_INDEX_MAX = 999;
const UPDATE_TRACK_KEYS: ReadonlySet<string> = new Set([
  "trackId",
  "eventId",
  "icon",
  "marketingDescription",
  "orderIndex",
  "listed",
]);

type TrackPatch = {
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
  const patch: TrackPatch = {};
  if (params.icon !== undefined) {
    if (params.icon !== null && !isTrackIconToken(params.icon)) {
      throw new Error(`icon must be null or one of: ${TRACK_ICON_TOKENS.join(", ")}`);
    }
    patch.icon = params.icon;
  }
  if (params.marketingDescription !== undefined) {
    const value = params.marketingDescription;
    if (value !== null && typeof value !== "string") {
      throw new Error("marketingDescription must be a string or null");
    }
    const trimmed = value === null ? "" : value.trim();
    if (trimmed.length > TRACK_MARKETING_DESCRIPTION_MAX) {
      throw new Error(
        `marketingDescription must be at most ${TRACK_MARKETING_DESCRIPTION_MAX} characters`
      );
    }
    patch.marketingDescription = trimmed.length > 0 ? trimmed : null;
  }
  if (params.orderIndex !== undefined) {
    const value = params.orderIndex;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > TRACK_ORDER_INDEX_MAX
    ) {
      throw new Error(`orderIndex must be an integer from 0 to ${TRACK_ORDER_INDEX_MAX}`);
    }
    patch.orderIndex = value;
  }
  if (params.listed !== undefined) {
    if (typeof params.listed !== "boolean") throw new Error("listed must be a boolean");
    patch.listed = params.listed;
  }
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
  const existing = await prisma.track.findUnique({
    where: { id: trackId },
    select: {
      eventId: true,
      event: { select: { slug: true } },
      icon: true,
      marketingDescription: true,
      orderIndex: true,
      listed: true,
    },
  });
  if (!existing) throw new Error("Track not found");
  // eventInScope pins an event-scoped key; the resolved eventId also pins a
  // system-wide key or Clerk human to the event it named.
  if (!eventInScope(ctx, existing.eventId) || (eventId !== null && eventId !== existing.eventId)) {
    throw new Error("Track is outside this API key's event scope");
  }

  const updated = await prisma.track.update({
    where: { id: trackId },
    data: patch,
    select: TRACK_TOOL_SELECT,
  });
  const previous = Object.fromEntries(
    Object.keys(patch).map((key) => [key, existing[key as keyof TrackPatch]])
  );
  await revalidateTrackPages(existing.event.slug);
  await audit(ctx, "MCP_UPDATE_TRACK", "track", trackId, {
    eventId: existing.eventId,
    patch,
    previous,
  });
  return updated;
}
