/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The closed set of `Track.icon` tokens the public TRACKS section can render.
 * Pure data (no React, no lucide) so the MCP `update_track` handler can
 * validate input without pulling the renderer into the server bundle.
 * `tracks.tsx` types its icon map against this tuple, so a token added here
 * without an icon fails `tsc`.
 */
export const TRACK_ICON_TOKENS = [
  'enterprise',
  'users',
  'builders',
  'engineers',
  'executives',
  'governance',
  'sovereignty',
  'demo-theater',
  'vector-memory',
  'small-business',
  'deep-thoughts',
  'workshop',
] as const;

export type TrackIconToken = (typeof TRACK_ICON_TOKENS)[number];

export function isTrackIconToken(value: unknown): value is TrackIconToken {
  return (
    typeof value === 'string' &&
    (TRACK_ICON_TOKENS as readonly string[]).includes(value)
  );
}
