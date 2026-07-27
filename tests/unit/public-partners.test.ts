/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { mapPartnersForPublicPage } from '../../src/lib/public-partners';

describe('public partners presentation (#736)', () => {
  it('maps community partner rows and strips DiceBear placeholder logos (#718)', () => {
    const views = mapPartnersForPublicPage([
      {
        id: 'es-1',
        companyName: 'Local Makers Guild',
        logoUrl: 'https://api.dicebear.com/7.x/shapes/svg?seed=LocalMakers',
        website: 'https://makers.example',
      },
      {
        id: 'es-2',
        companyName: 'Helios Dynamics',
        logoUrl: null,
        website: null,
      },
      {
        id: 'es-3',
        companyName: 'Real Org',
        logoUrl: '/sponsors/uploads/real-org.png',
        website: 'https://real.example',
      },
    ]);

    expect(views).toHaveLength(3);

    // DiceBear shapes → no public logo (wordmark fallback); website preserved.
    expect(views[0]).toEqual({
      id: 'es-1',
      companyName: 'Local Makers Guild',
      logoUrl: null,
      website: 'https://makers.example',
    });

    // Known Space Jam demo name without stored logo → hand-designed mark.
    expect(views[1].id).toBe('es-2');
    expect(views[1].logoUrl).toBe('/sponsors/space-jam/helios-dynamics.svg');
    expect(views[1].website).toBeNull();

    // Real self-hosted logo passes through unchanged.
    expect(views[2]).toEqual({
      id: 'es-3',
      companyName: 'Real Org',
      logoUrl: '/sponsors/uploads/real-org.png',
      website: 'https://real.example',
    });
  });

  it('returns an empty list for the empty-state path (no partners)', () => {
    expect(mapPartnersForPublicPage([])).toEqual([]);
  });

  it('treats protocol-relative DiceBear URLs as placeholders (#718)', () => {
    const [view] = mapPartnersForPublicPage([
      {
        id: 'es-proto',
        companyName: 'Unknown Partner',
        logoUrl: '//api.dicebear.com/7.x/shapes/svg?seed=x',
        website: null,
      },
    ]);
    expect(view.logoUrl).toBeNull();
  });
});
