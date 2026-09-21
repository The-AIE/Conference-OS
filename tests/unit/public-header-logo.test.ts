/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { resolvePublicHeaderLogo } from '../../src/lib/public-header-logo';

describe('resolvePublicHeaderLogo (#834)', () => {
  it('prefers the event logo when both event and org logos are set', () => {
    expect(
      resolvePublicHeaderLogo({
        eventLogo: '/events/ai-space-jam/logo.svg',
        orgLogo: '/brand/space-jam-lockup.svg',
      })
    ).toBe('/events/ai-space-jam/logo.svg');
  });

  it('uses the organization logo on site-level pages (no event logo)', () => {
    expect(
      resolvePublicHeaderLogo({
        eventLogo: null,
        orgLogo: '/brand/space-jam-lockup.svg',
      })
    ).toBe('/brand/space-jam-lockup.svg');
  });

  it('never falls back to the ConferenceOS product mark on public pages', () => {
    expect(resolvePublicHeaderLogo({ eventLogo: null, orgLogo: null })).toBeNull();
    expect(resolvePublicHeaderLogo({})).toBeNull();
  });

  it('treats blank and whitespace-only logos as missing', () => {
    expect(
      resolvePublicHeaderLogo({ eventLogo: '   ', orgLogo: '\t' })
    ).toBeNull();
    expect(
      resolvePublicHeaderLogo({ eventLogo: '', orgLogo: '/org.svg' })
    ).toBe('/org.svg');
  });

  it('uses org logo when the event logo is blank', () => {
    expect(
      resolvePublicHeaderLogo({
        eventLogo: '  ',
        orgLogo: 'https://cdn.example.com/org.png',
      })
    ).toBe('https://cdn.example.com/org.png');
  });
});
