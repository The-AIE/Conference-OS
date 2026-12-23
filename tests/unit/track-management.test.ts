/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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


describe("canonical track names (#105)", () => {
  it.each([["zero width space", "\u200b"], ["word joiner", "\u2060"], ["embedded format", "A\u200bB"], ["control", "A\u0001B"], ["newline", "A\nB"]])("rejects %s", async (_label, name) => {
    const { readTrackName } = await import("@/lib/track-management");
    expect(() => readTrackName(name)).toThrow();
  });
  it("normalizes accents before storage, collision and code-point length checks", async () => {
    const { readTrackName, normalizeTrackName } = await import("@/lib/track-management");
    expect(readTrackName(" Cafe\u0301 ")).toBe("Café");
    expect(normalizeTrackName(" Cafe\u0301 ")).toBe(normalizeTrackName("CAFÉ"));
    expect(readTrackName("e\u0301".repeat(120))).toBe("é".repeat(120));
    expect(() => readTrackName("e\u0301".repeat(121))).toThrow();
    expect(readTrackName("日本語 العربية 😀")).toBe("日本語 العربية 😀");
  });
});
