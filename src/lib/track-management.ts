/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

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
