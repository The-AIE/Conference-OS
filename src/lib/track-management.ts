/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isTrackIconToken, TRACK_ICON_TOKENS } from "../components/homepage/track-icon-tokens";
import { appError, toAppError } from "./errors";

export function buildEventScopedTrackWhere(eventId: string, trackId: string) {
  return { id: trackId, eventId };
}

export function trackDeletionBlocker(sessionCount: number) {
  if (sessionCount === 0) return null;

  const sessionLabel = sessionCount === 1 ? 'session' : 'sessions';
  return `Move or remove ${sessionCount} ${sessionLabel} before deleting this track.`;
}

export function roomBelongsToEventVenue(
  eventVenueId: string | null,
  roomVenueId: string | null
) {
  return Boolean(eventVenueId && roomVenueId && eventVenueId === roomVenueId);
}


// Shared by MCP create and update. Update retains its existing UTF-16 limit;
// create measures Unicode code points as its public contract requires.
export const TRACK_MARKETING_DESCRIPTION_MAX = 600;
const TRACK_ORDER_INDEX_MAX = 999;

type TrackPatch = {
  icon?: string | null;
  marketingDescription?: string | null;
  orderIndex?: number;
  listed?: boolean;
};

export function readTrackPresentation(
  params: Record<string, unknown>,
  lengthUnit: "utf16" | "codePoints" = "utf16",
): TrackPatch {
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
    if ((lengthUnit === "codePoints" ? [...trimmed].length : trimmed.length) > TRACK_MARKETING_DESCRIPTION_MAX) {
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
  return patch;
}

export function normalizeTrackName(name: string): string {
  return name.normalize("NFC").trim().toLocaleLowerCase("en-US").normalize("NFC");
}

export function readTrackName(value: unknown): string {
  const name = typeof value === "string" ? value.normalize("NFC").trim() : "";
  if (!name || [...name].length > 120 || /[\p{Cc}\p{Cf}]/u.test(value as string)) {
    throw new Error("name must be a trimmed string of 1 to 120 Unicode code points");
  }
  return name;
}

export const CREATE_TRACK_COLUMNS = ["name", "description", "icon", "marketingDescription", "orderIndex", "listed"] as const;
const CREATE_TRACK_KEYS: ReadonlySet<string> = new Set([...CREATE_TRACK_COLUMNS, "eventId", "dryRun", "confirm"]);

export function readCreateTrack(params: Record<string, unknown>) {
  const unknown = Object.keys(params).filter(key => !CREATE_TRACK_KEYS.has(key));
  if (unknown.length) throw appError("ERR_API_001", { message: `Unknown create_track field(s): ${unknown.join(", ")}`, exposeMessage: false });
  try {
    const name = readTrackName(params.name);
    if (params.description !== undefined && params.description !== null && typeof params.description !== "string") {
      throw new Error("description must be a string or null");
    }
    return {
      name,
      description: typeof params.description === "string" ? params.description.trim() || null : null,
      icon: null,
      marketingDescription: null,
      orderIndex: 0,
      listed: true,
      ...readTrackPresentation(params, "codePoints"),
    };
  } catch (error) {
    // This pure validator emits fixed diagnostics; unknown field names were handled above.
    throw toAppError(error, "ERR_API_001");
  }
}
