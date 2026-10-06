/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  ATAI_2027_RALEIGH_GALLERY,
  ATAI_2027_ROOM_TO_GROW,
  getAtai2027VenueHero,
  isAllThingsAi2027,
  isAllThingsAi2027Event,
} from '@/lib/atai-2027-public-content';

describe('All Things AI 2027 public page content', () => {
  it('limits the About gallery to the exact organization and event', () => {
    expect(isAllThingsAi2027('All Things AI', 'all-things-ai-2027')).toBe(true);
    expect(isAllThingsAi2027('Another Organizer', 'all-things-ai-2027')).toBe(false);
    expect(isAllThingsAi2027('All Things AI', 'another-event')).toBe(false);
    expect(isAllThingsAi2027Event('another-event')).toBe(false);
    expect(ATAI_2027_RALEIGH_GALLERY).toHaveLength(4);
    expect(
      ATAI_2027_RALEIGH_GALLERY.filter((photo) => 'credit' in photo).map(
        (photo) => photo.credit,
      ),
    ).toEqual([
      'Photo: Bryan Regan/visitRaleigh.com',
      'Photo: Bryan Regan/visitRaleigh.com',
    ]);
    expect(ATAI_2027_ROOM_TO_GROW.src).toBe(
      '/events/all-things-ai-2027/photos/raleigh-room-to-grow.webp',
    );
    expect(ATAI_2027_ROOM_TO_GROW.caption).toContain('Red Hat Amphitheater');
    expect(ATAI_2027_ROOM_TO_GROW.credit).toBe('Rendering: LMN Architects');
  });

  it('shows the venue hero only for the matching Raleigh Convention Center', () => {
    const venue = {
      address: '500 S Salisbury St',
      city: 'Raleigh',
      state: 'NC',
    };
    expect(
      getAtai2027VenueHero({ eventSlug: 'all-things-ai-2027', venue })?.src,
    ).toContain('raleigh-convention-center-night.webp');
    expect(
      getAtai2027VenueHero({ eventSlug: 'another-event', venue }),
    ).toBeNull();
    expect(
      getAtai2027VenueHero({
        eventSlug: 'all-things-ai-2027',
        venue: { ...venue, city: 'Charlotte' },
      }),
    ).toBeNull();
  });
});
