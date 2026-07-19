/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildEventScopedTrackWhere,
  roomBelongsToEventVenue,
  trackDeletionBlocker,
} from '@/lib/track-management';

describe('track management guards', () => {
  it('scopes track mutations to both the event and track identifiers', () => {
    expect(buildEventScopedTrackWhere('event_one', 'track_one')).toEqual({
      id: 'track_one',
      eventId: 'event_one',
    });
  });

  it('only permits rooms from the event venue', () => {
    expect(roomBelongsToEventVenue('venue_one', 'venue_one')).toBe(true);
    expect(roomBelongsToEventVenue('venue_one', 'venue_two')).toBe(false);
    expect(roomBelongsToEventVenue(null, 'venue_one')).toBe(false);
  });

  it('blocks deletion until all sessions have been moved or removed', () => {
    expect(trackDeletionBlocker(0)).toBeNull();
    expect(trackDeletionBlocker(1)).toBe(
      'Move or remove 1 session before deleting this track.'
    );
    expect(trackDeletionBlocker(3)).toBe(
      'Move or remove 3 sessions before deleting this track.'
    );
  });
});
