/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
