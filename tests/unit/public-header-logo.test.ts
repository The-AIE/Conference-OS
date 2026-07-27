/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { CONFERENCEOS_MARK_PATH } from '../../src/lib/product-brand';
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

  it('falls back to the ConferenceOS product mark when neither logo is set', () => {
    expect(resolvePublicHeaderLogo({ eventLogo: null, orgLogo: null })).toBe(
      CONFERENCEOS_MARK_PATH
    );
    expect(resolvePublicHeaderLogo({})).toBe(CONFERENCEOS_MARK_PATH);
  });

  it('treats blank and whitespace-only logos as missing', () => {
    expect(
      resolvePublicHeaderLogo({ eventLogo: '   ', orgLogo: '\t' })
    ).toBe(CONFERENCEOS_MARK_PATH);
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

  it('returns the committed product path (not a remote conferenceos.io URL)', () => {
    const resolved = resolvePublicHeaderLogo({
      eventLogo: null,
      orgLogo: null,
    });
    expect(resolved).toBe('/brand/conferenceos-mark.svg');
    expect(resolved.startsWith('/')).toBe(true);
    expect(resolved).not.toMatch(/conferenceos\.io/i);
  });
});
