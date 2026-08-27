/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { resolveEventThemeCss } from '@/lib/event-theme-css';
import { IDENTITY_FALLBACKS } from '@/lib/event-identity';
import { THEME_FONTS } from '@/lib/theme';

describe('resolveEventThemeCss (#1451)', () => {
  // The regression this whole issue is about: before the fix the layout built
  // theme CSS from the Event row alone, so an org-level brand never appeared on
  // public event pages. Here the event sets nothing and the organization sets a
  // primary colour — the resolved CSS must carry the ORG colour.
  it('applies an organization brand when the event overrides nothing', () => {
    const { css, identity } = resolveEventThemeCss(
      { themePrimaryColor: '#8b0000' },
      {
        themePrimaryColor: null,
        themeAccentColor: null,
        themeDarkBg: null,
        themeFont: null,
        themeButtonStyle: null,
      }
    );
    expect(css).toContain('--color-nebula-500: #8b0000');
    expect(identity.sources.primaryColor).toBe('organization');
  });

  it('lets an event value override the organization value', () => {
    const { css, identity } = resolveEventThemeCss(
      { themePrimaryColor: '#8b0000' },
      { themePrimaryColor: '#123456' }
    );
    expect(css).toContain('--color-nebula-500: #123456');
    expect(css).not.toContain('#8b0000');
    expect(identity.sources.primaryColor).toBe('event');
  });

  it('inherits the organization font, so the resolved font key is the org font', () => {
    const { fontKey, identity } = resolveEventThemeCss(
      { themeFont: 'inter' },
      { themeFont: null }
    );
    expect(fontKey).toBe('inter');
    expect(identity.sources.font).toBe('organization');
    // The layout loads a Google Font stylesheet from this key.
    expect(THEME_FONTS[fontKey]?.googleCss).toContain('Inter');
  });

  it('falls back to the ConferenceOS default when neither layer brands anything', () => {
    const { css, fontKey, identity } = resolveEventThemeCss(null, null);
    expect(css).toContain(`--color-nebula-500: ${IDENTITY_FALLBACKS.primaryColor}`);
    expect(fontKey).toBe(IDENTITY_FALLBACKS.font);
    expect(Object.values(identity.sources).every((s) => s === 'fallback')).toBe(true);
  });

  it('resolves with an absent organization row (fresh install) rather than throwing', () => {
    const { css } = resolveEventThemeCss(null, { themeAccentColor: '#00ff00' });
    expect(css).toContain('--color-rocket-500: #00ff00');
  });
});
