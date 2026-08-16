/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  projectWorkshopMaterialsForViewer,
  registrationGrantsWorkshopAccess,
} from '@/lib/workshop-access';

describe('registrationGrantsWorkshopAccess', () => {
  it('returns true for a ticket-holder with a non-cancelled registration', () => {
    expect(registrationGrantsWorkshopAccess('user_abc', 'CONFIRMED')).toBe(true);
    expect(registrationGrantsWorkshopAccess('user_abc', 'PENDING')).toBe(true);
    expect(registrationGrantsWorkshopAccess('user_abc', 'CHECKED_IN')).toBe(true);
    expect(registrationGrantsWorkshopAccess('user_abc', 'GROUP_RESERVED')).toBe(true);
  });

  it('returns false when there is no registration', () => {
    expect(registrationGrantsWorkshopAccess('user_abc', null)).toBe(false);
    expect(registrationGrantsWorkshopAccess('user_abc', undefined)).toBe(false);
  });

  it('returns false for a cancelled registration', () => {
    expect(registrationGrantsWorkshopAccess('user_abc', 'CANCELLED')).toBe(false);
  });

  it('returns false for a disputed (frozen) registration', () => {
    expect(registrationGrantsWorkshopAccess('user_abc', 'DISPUTED')).toBe(false);
  });

  it('returns false when the viewer is logged out', () => {
    expect(registrationGrantsWorkshopAccess(null, 'CONFIRMED')).toBe(false);
    expect(registrationGrantsWorkshopAccess(undefined, 'CONFIRMED')).toBe(false);
    expect(registrationGrantsWorkshopAccess('', 'CONFIRMED')).toBe(false);
  });
});

describe('projectWorkshopMaterialsForViewer', () => {
  const materials = [
    {
      id: 'm2',
      title: 'Slides',
      description: 'Deck',
      url: 'https://example.com/slides',
      kind: 'slides',
      isGated: true,
      displayOrder: 2,
    },
    {
      id: 'm1',
      title: 'Prereq reading',
      description: 'Read first',
      url: 'https://example.com/prereq',
      kind: 'prereq',
      isGated: false,
      displayOrder: 1,
    },
  ];

  it('always exposes non-gated URLs and strips gated URLs without a ticket', () => {
    const projected = projectWorkshopMaterialsForViewer(materials, false);
    expect(projected.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(projected[0]).toMatchObject({
      url: 'https://example.com/prereq',
      locked: false,
    });
    expect(projected[1]).toMatchObject({
      url: null,
      locked: true,
      title: 'Slides',
    });
  });

  it('exposes gated URLs for ticket holders', () => {
    const projected = projectWorkshopMaterialsForViewer(materials, true);
    expect(projected[1]).toMatchObject({
      url: 'https://example.com/slides',
      locked: false,
    });
  });
});
