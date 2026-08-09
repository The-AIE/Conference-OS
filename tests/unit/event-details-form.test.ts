/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  EVENT_DETAILS_URL_FIELDS,
  EVENT_DETAILS_URL_MAX_LENGTH,
  eventDetailsUrlFieldError,
  validateEventDetailsUrlFields,
} from '@/lib/event-details-form';

/**
 * Event Details section on /organizer/events/[slug]/settings — same client
 * pre-check path the form runs before updateEventDetails (#1209 gap: the
 * owner's screenshot was this form's Banner URL, not site organization).
 */
describe('validateEventDetailsUrlFields (#1209 event settings)', () => {
  it('accepts empty optional URL fields and a short https banner', () => {
    expect(validateEventDetailsUrlFields({})).toEqual({});
    expect(
      validateEventDetailsUrlFields({
        bannerUrl: '',
        websiteUrl: '   ',
        linkedinUrl: '',
      })
    ).toEqual({});
    expect(
      validateEventDetailsUrlFields({
        bannerUrl: 'https://cdn.example.com/events/demo/banner.webp',
        websiteUrl: 'https://example.com',
        linkedinUrl: 'https://linkedin.com/company/example',
      })
    ).toEqual({});
  });

  it('rejects an inlined data: banner client-side so the payload never leaves the browser', () => {
    // Mirrors the live bug: Banner held data:image/webp;base64,… which never
    // reached normalizeOptionalHttpUrl because the body exceeded Next's 1MB
    // server-action limit. The pure client validator must fail closed first.
    const dataUri = 'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq';
    const errors = validateEventDetailsUrlFields({ bannerUrl: dataUri });
    expect(errors.bannerUrl).toBeDefined();
    expect(errors.bannerUrl).toMatch(/inlined|data:/i);
    expect(errors.bannerUrl).toMatch(/Banner URL|https:\/\/|host/i);
  });

  it('rejects over-length banner values under the shared URL cap', () => {
    const oversized = `https://cdn.example.com/${'a'.repeat(EVENT_DETAILS_URL_MAX_LENGTH)}`;
    expect(oversized.length).toBeGreaterThan(EVENT_DETAILS_URL_MAX_LENGTH);
    const errors = validateEventDetailsUrlFields({ bannerUrl: oversized });
    expect(errors.bannerUrl).toBeDefined();
    expect(errors.bannerUrl).toMatch(/URL|characters|inlined/i);
  });

  it('prefers the data: diagnosis for a multi-MB inlined banner', () => {
    const hugeDataUri = `data:image/webp;base64,${'A'.repeat(50_000)}`;
    const errors = validateEventDetailsUrlFields({ bannerUrl: hugeDataUri });
    expect(errors.bannerUrl).toMatch(/inlined|data:/i);
  });

  it('still accepts a realistic short https banner so a correct save is not blocked', () => {
    expect(
      validateEventDetailsUrlFields({
        bannerUrl: 'https://cdn.example.com/brand/banner.webp',
      })
    ).toEqual({});
  });

  it('validates website and linkedin with the same guard (not only banner)', () => {
    const dataUri = 'data:image/png;base64,iVBORw0KGgo=';
    const errors = validateEventDetailsUrlFields({
      websiteUrl: dataUri,
      linkedinUrl: 'not a url',
    });
    expect(errors.websiteUrl).toMatch(/inlined|data:/i);
    expect(errors.linkedinUrl).toBeDefined();
  });

  it('does not accept site-relative paths for banner (server uses absolute http(s) only)', () => {
    // Event.bannerUrl goes through normalizeOptionalHttpUrl (no path carve-out),
    // unlike Organization.logoUrl / Event.logoUrl branding.
    const errors = validateEventDetailsUrlFields({
      bannerUrl: '/events/demo/banner.jpg',
    });
    expect(errors.bannerUrl).toBeDefined();
  });

  it('covers every declared Event Details URL field', () => {
    for (const field of EVENT_DETAILS_URL_FIELDS) {
      const errors = validateEventDetailsUrlFields({
        [field.key]: 'not a url',
      });
      expect(errors[field.key], `${field.key} should be validated`).toBeDefined();
    }
  });
});

describe('eventDetailsUrlFieldError', () => {
  it('matches validateEventDetailsUrlFields for banner', () => {
    expect(
      eventDetailsUrlFieldError('bannerUrl', 'https://cdn.example.com/b.webp')
    ).toBeUndefined();
    expect(
      eventDetailsUrlFieldError(
        'bannerUrl',
        'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4'
      )
    ).toMatch(/inlined|data:/i);
  });
});
