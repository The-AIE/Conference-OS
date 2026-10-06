/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export const ATAI_2027_EVENT_SLUG = 'all-things-ai-2027';
export const ATAI_ORGANIZATION_NAME = 'All Things AI';

export const ATAI_2027_VENUE_HERO = {
  src: '/events/all-things-ai-2027/photos/raleigh-convention-center-night.webp',
  alt: 'Raleigh Convention Center lit blue at night in downtown Raleigh.',
  caption:
    'Raleigh Convention Center, now the Atlantic Union Bank Convention Center.',
  credit: 'Image: SkySite Images',
  width: 1024,
  height: 576,
} as const;

export const ATAI_2027_ROOM_TO_GROW = {
  src: '/events/all-things-ai-2027/photos/raleigh-room-to-grow.webp',
  alt: 'Rendering of a crowded outdoor Red Hat Amphitheater beneath its sweeping canopy in downtown Raleigh.',
  caption:
    'Raleigh’s convention-center expansion begins with the relocated Red Hat Amphitheater, adding another place for the community to gather downtown.',
  credit: 'Rendering: LMN Architects',
  width: 688,
  height: 445,
  sourceUrl: 'https://www.redhatamphitheater.com/about/relocation',
} as const;

export const ATAI_2027_RALEIGH_GALLERY = [
  {
    src: '/events/all-things-ai-2027/photos/downtown-raleigh-welcome-mural.webp',
    alt: 'A colorful All Are Welcome Raleigh mural on a downtown brick wall.',
    caption: 'A downtown welcome that says it plainly.',
    width: 1800,
    height: 1200,
  },
  {
    src: '/events/all-things-ai-2027/photos/downtown-raleigh-outdoor-stage.webp',
    alt: 'A full crowd gathered for an outdoor performance in downtown Raleigh.',
    caption: 'A packed outdoor crowd in the heart of downtown.',
    width: 1200,
    height: 800,
  },
  {
    src: '/events/all-things-ai-2027/photos/downtown-raleigh-train-sunset.webp',
    alt: 'A train passing through downtown Raleigh at sunset.',
    caption: 'Downtown Raleigh at sunset.',
    credit: 'Photo: Bryan Regan/visitRaleigh.com',
    width: 1200,
    height: 800,
  },
  {
    src: '/events/all-things-ai-2027/photos/downtown-raleigh-skyline-dusk.webp',
    alt: 'The Raleigh skyline at dusk, framed by trees above a roadway.',
    caption: 'Raleigh after the workday.',
    credit: 'Photo: Bryan Regan/visitRaleigh.com',
    width: 1200,
    height: 800,
  },
] as const;

export function isAllThingsAi2027(
  organizationName: string | null | undefined,
  eventSlug: string | null | undefined,
): boolean {
  return (
    organizationName?.trim().toLocaleLowerCase() ===
      ATAI_ORGANIZATION_NAME.toLocaleLowerCase() &&
    isAllThingsAi2027Event(eventSlug)
  );
}

/** Event slugs are unique, so public event-specific assets can be scoped safely. */
export function isAllThingsAi2027Event(
  eventSlug: string | null | undefined,
): boolean {
  return eventSlug === ATAI_2027_EVENT_SLUG;
}

export function getAtai2027VenueHero(input: {
  eventSlug: string;
  venue: {
    address: string;
    city: string;
    state: string;
  } | null;
}) {
  const venue = input.venue;
  const address = venue?.address.trim().toLocaleLowerCase() ?? '';

  if (
    input.eventSlug !== ATAI_2027_EVENT_SLUG ||
    venue?.city.trim().toLocaleLowerCase() !== 'raleigh' ||
    venue.state.trim().toLocaleLowerCase() !== 'nc' ||
    !address.includes('500 s salisbury')
  ) {
    return null;
  }

  return ATAI_2027_VENUE_HERO;
}
