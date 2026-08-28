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

  // Regression guard for the Codex review of PR #1585: an unbranded event must
  // emit NO scoped theme CSS, so it keeps inheriting globals.css exactly as it
  // did before #1451. Emitting the resolved fallback palette here would re-shade
  // the launchpad hexes into variables that differ from the globals (e.g.
  // rocket-500 #ef8b39 vs global #ec7723) and visibly shift every unbranded
  // event. Only the resolved fontKey is still exposed (for the layout's font
  // link / broadside decision), which is inert at the fallback.
  it('emits no scoped CSS when neither layer brands anything (inherits globals)', () => {
    const { css, fontKey, identity } = resolveEventThemeCss(null, null);
    expect(css).toBe('');
    expect(css).not.toContain(IDENTITY_FALLBACKS.primaryColor);
    expect(fontKey).toBe(IDENTITY_FALLBACKS.font);
    expect(Object.values(identity.sources).every((s) => s === 'fallback')).toBe(true);
  });

  // Partial branding: the configured token is emitted; the tokens that fell
  // through to the fallback stay unset (no launchpad accent leaking in).
  it('emits only the tokens an actual layer configured, not fallback tokens', () => {
    const { css } = resolveEventThemeCss(
      { themePrimaryColor: '#8b0000' },
      null
    );
    expect(css).toContain('--color-nebula-500: #8b0000');
    // accent fell through to fallback → the launchpad accent must NOT appear.
    expect(css).not.toContain('--color-rocket-500');
    expect(css).not.toContain(IDENTITY_FALLBACKS.accentColor);
  });

  it('resolves with an absent organization row (fresh install) rather than throwing', () => {
    const { css } = resolveEventThemeCss(null, { themeAccentColor: '#00ff00' });
    expect(css).toContain('--color-rocket-500: #00ff00');
  });

  // #1463: pick() used to accept an invalid event hex as present, so
  // resolveEventThemeCss labelled it `event` and handed the typo to
  // buildThemeCss, which dropped it and left the page on global CSS
  // defaults. Validity-aware pick() now takes the valid org hex instead.
  it('emits the organization color when the event hex is invalid (#1463)', () => {
    const { css, identity } = resolveEventThemeCss(
      { themePrimaryColor: '#8b0000' },
      { themePrimaryColor: 'not-a-hex' }
    );
    expect(identity.sources.primaryColor).toBe('organization');
    expect(identity.invalidLevels.primaryColor).toEqual(['event']);
    expect(css).toContain('--color-nebula-500: #8b0000');
    expect(css).not.toContain('not-a-hex');
  });
});
