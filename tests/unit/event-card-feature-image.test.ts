/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import { eventCardFeatureImageUrl } from '@/lib/event-card-presentation';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('eventCardFeatureImageUrl', () => {
  it('rewrites a stored image data URI to the banner route when a slug is present', () => {
    expect(eventCardFeatureImageUrl({ bannerUrl: PNG, slug: 'a b' })).toBe('/api/events/a%20b/banner');
  });

  it('keeps the data URI when the slug is missing, and keeps every other URL', () => {
    expect(eventCardFeatureImageUrl({ bannerUrl: PNG })).toBe(PNG);
    expect(eventCardFeatureImageUrl({ bannerUrl: PNG, slug: '  ' })).toBe(PNG);
    expect(eventCardFeatureImageUrl({ bannerUrl: ' https://cdn.example/a.png ', slug: 'summit' })).toBe(
      'https://cdn.example/a.png',
    );
    expect(eventCardFeatureImageUrl({ bannerUrl: 'data:image/svg+xml;base64,PHN2Zw==', slug: 'summit' })).toBe(
      'data:image/svg+xml;base64,PHN2Zw==',
    );
  });

  it('returns null for a blank banner', () => {
    expect(eventCardFeatureImageUrl({ bannerUrl: '  ', slug: 'summit' })).toBeNull();
    expect(eventCardFeatureImageUrl({})).toBeNull();
  });
});
