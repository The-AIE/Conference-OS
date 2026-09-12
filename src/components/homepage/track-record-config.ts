/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * TRACK_RECORD config (#1983): the home page's year-round track record,
 * drawn from the Meetup events All Things AI hosted. Pure parser, shared by
 * the renderer and the config-schema registry.
 *
 * Foundation scope: only `title` is accepted, with a default. The track
 * record lane extends the shape (summary, formats, membership, call to
 * action) and updates TRACK_RECORD_ACCEPTED_SHAPE with it.
 */

export const TRACK_RECORD_ACCEPTED_SHAPE = '{ title?: string }';

export const DEFAULT_TRACK_RECORD_TITLE =
  "We don't just have a conference. We have a track record.";

export interface TrackRecordConfig {
  title: string;
}

function ownString(config: unknown, key: string): string | null {
  try {
    if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
    if (!Object.prototype.hasOwnProperty.call(config, key)) return null;
    const value = Reflect.get(config, key);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function parseTrackRecordConfig(config: unknown): TrackRecordConfig {
  return { title: ownString(config, 'title') ?? DEFAULT_TRACK_RECORD_TITLE };
}
