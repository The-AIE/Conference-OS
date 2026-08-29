/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  geometryFromFormFields,
  normalizeOptionalFloorPlanUrl,
  parseBoothGeometry,
  planVenueBoothInstantiation,
  type VenueBoothTemplate,
} from '@/lib/venue-booth-layout';

const booth = (
  partial: Partial<VenueBoothTemplate> & Pick<VenueBoothTemplate, 'id' | 'boothNumber'>
): VenueBoothTemplate => ({
  sizeLabel: partial.sizeLabel ?? '10x10',
  geometry: partial.geometry ?? { x: 10, y: 20, w: 5, h: 5 },
  displayOrder: partial.displayOrder ?? 0,
  archived: partial.archived ?? false,
  ...partial,
});

const templates: VenueBoothTemplate[] = [
  booth({ id: 'vb-1', boothNumber: 'A-1', sizeLabel: '10x10', geometry: { x: 1, y: 2, w: 3, h: 4 } }),
  booth({ id: 'vb-2', boothNumber: 'A-2', sizeLabel: '10x12', geometry: { x: 10, y: 2, w: 4, h: 4 } }),
  booth({ id: 'vb-3', boothNumber: 'B-1', sizeLabel: '10x10', geometry: null }),
];

describe('parseBoothGeometry', () => {
  it('parses object and JSON string forms', () => {
    expect(parseBoothGeometry({ x: 1, y: 2, w: 3, h: 4 })).toEqual({
      x: 1,
      y: 2,
      w: 3,
      h: 4,
    });
    expect(parseBoothGeometry('{"x":5,"y":6,"w":7,"h":8}')).toEqual({
      x: 5,
      y: 6,
      w: 7,
      h: 8,
    });
  });

  it('returns null for missing or invalid input', () => {
    expect(parseBoothGeometry(null)).toBeNull();
    expect(parseBoothGeometry(undefined)).toBeNull();
    expect(parseBoothGeometry('')).toBeNull();
    expect(parseBoothGeometry({ x: 1, y: 2, w: 0, h: 4 })).toBeNull();
    expect(parseBoothGeometry({ x: 1, y: 2 })).toBeNull();
    expect(parseBoothGeometry('not-json')).toBeNull();
  });
});

describe('geometryFromFormFields', () => {
  it('returns null when all empty', () => {
    expect(geometryFromFormFields({})).toBeNull();
    expect(geometryFromFormFields({ x: '', y: '', w: '', h: '' })).toBeNull();
  });

  it('requires all four fields when any is set', () => {
    expect(() => geometryFromFormFields({ x: '1', y: '2' })).toThrow(/all four/i);
  });

  it('parses complete form values', () => {
    expect(
      geometryFromFormFields({ x: '10', y: '20', w: '5.5', h: '6' })
    ).toEqual({ x: 10, y: 20, w: 5.5, h: 6 });
  });
});

describe('normalizeOptionalFloorPlanUrl', () => {
  it('accepts same-origin public asset paths', () => {
    expect(
      normalizeOptionalFloorPlanUrl(
        '/venues/raleigh-convention-center/ballroom-level.webp'
      )
    ).toBe('/venues/raleigh-convention-center/ballroom-level.webp');
  });

  it('clears empty values', () => {
    expect(normalizeOptionalFloorPlanUrl('')).toBeNull();
    expect(normalizeOptionalFloorPlanUrl('   ')).toBeNull();
  });

  it('rejects protocol-relative URLs as paths', () => {
    expect(() =>
      normalizeOptionalFloorPlanUrl('//evil.example/x.png')
    ).toThrow();
  });
});

describe('planVenueBoothInstantiation', () => {
  it('copies selected booths with layout floor plan as mapUrl and provenance', () => {
    const plan = planVenueBoothInstantiation({
      selectedVenueBoothIds: ['vb-1', 'vb-2'],
      venueBooths: templates,
      floorPlanUrl: '/venues/raleigh-convention-center/main-level.webp',
      existingEventBoothNumbers: [],
    });

    expect(plan.skippedAlreadyInstantiated).toEqual([]);
    expect(plan.skippedMissing).toEqual([]);
    expect(plan.toCreate).toEqual([
      {
        boothNumber: 'A-1',
        sizeLabel: '10x10',
        geometry: { x: 1, y: 2, w: 3, h: 4 },
        mapUrl: '/venues/raleigh-convention-center/main-level.webp',
        sourceVenueBoothId: 'vb-1',
      },
      {
        boothNumber: 'A-2',
        sizeLabel: '10x12',
        geometry: { x: 10, y: 2, w: 4, h: 4 },
        mapUrl: '/venues/raleigh-convention-center/main-level.webp',
        sourceVenueBoothId: 'vb-2',
      },
    ]);
  });

  it('skips booth numbers already on the event (unique constraint)', () => {
    const plan = planVenueBoothInstantiation({
      selectedVenueBoothIds: ['vb-1', 'vb-2', 'vb-3'],
      venueBooths: templates,
      floorPlanUrl: null,
      existingEventBoothNumbers: ['A-2', 'B-1'],
    });

    expect(plan.skippedAlreadyInstantiated).toEqual(['A-2', 'B-1']);
    expect(plan.toCreate).toHaveLength(1);
    expect(plan.toCreate[0].boothNumber).toBe('A-1');
    expect(plan.toCreate[0].mapUrl).toBeNull();
    expect(plan.toCreate[0].sourceVenueBoothId).toBe('vb-1');
  });

  it('dedupes selected ids and reports missing templates', () => {
    const plan = planVenueBoothInstantiation({
      selectedVenueBoothIds: ['vb-1', 'vb-1', 'ghost', 'vb-3'],
      venueBooths: templates,
      floorPlanUrl: '/map.webp',
      existingEventBoothNumbers: new Set(),
    });

    expect(plan.skippedMissing).toEqual(['ghost']);
    expect(plan.toCreate.map((r) => r.boothNumber)).toEqual(['A-1', 'B-1']);
    expect(plan.toCreate[1].geometry).toBeNull();
  });

  it('does not create duplicates when the same booth number is selected twice via different paths', () => {
    // Two templates shouldn't share a boothNumber on one layout, but defend anyway.
    const dupes: VenueBoothTemplate[] = [
      booth({ id: 'a', boothNumber: '101' }),
      booth({ id: 'b', boothNumber: '101' }),
    ];
    const plan = planVenueBoothInstantiation({
      selectedVenueBoothIds: ['a', 'b'],
      venueBooths: dupes,
      floorPlanUrl: null,
      existingEventBoothNumbers: [],
    });
    expect(plan.toCreate).toHaveLength(1);
    expect(plan.skippedAlreadyInstantiated).toEqual(['101']);
  });

  it('hard-excludes archived templates even when they are selected (#992)', () => {
    const withArchived: VenueBoothTemplate[] = [
      booth({ id: 'vb-1', boothNumber: 'A-1', archived: true }),
      booth({ id: 'vb-2', boothNumber: 'A-2' }),
    ];
    const plan = planVenueBoothInstantiation({
      selectedVenueBoothIds: ['vb-1', 'vb-2'],
      venueBooths: withArchived,
      floorPlanUrl: '/map.webp',
      existingEventBoothNumbers: [],
    });

    expect(plan.toCreate.map((r) => r.boothNumber)).toEqual(['A-2']);
    expect(plan.skippedArchived).toEqual(['A-1']);
    expect(plan.skippedMissing).toEqual([]);
    expect(plan.skippedAlreadyInstantiated).toEqual([]);
  });

  it('does not instantiate an archived template even if its number is not yet on the event', () => {
    const plan = planVenueBoothInstantiation({
      selectedVenueBoothIds: ['vb-retired'],
      venueBooths: [booth({ id: 'vb-retired', boothNumber: '91', archived: true })],
      floorPlanUrl: null,
      existingEventBoothNumbers: [],
    });
    expect(plan.toCreate).toEqual([]);
    expect(plan.skippedArchived).toEqual(['91']);
  });
});
