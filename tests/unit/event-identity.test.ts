/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { BUTTON_STYLES } from '@/lib/theme';
import {
  IDENTITY_FALLBACKS,
  identityInputFromRecord,
  isUnbranded,
  resolveEventIdentity,
} from '@/lib/event-identity';

describe('resolveEventIdentity', () => {
  it('prefers the event value over the organization value', () => {
    const r = resolveEventIdentity(
      { accentColor: '#111111' },
      { accentColor: '#222222' }
    );
    expect(r.accentColor).toBe('#222222');
    expect(r.sources.accentColor).toBe('event');
  });

  it('inherits from the organization when the event leaves it null', () => {
    const r = resolveEventIdentity({ accentColor: '#111111' }, { accentColor: null });
    expect(r.accentColor).toBe('#111111');
    expect(r.sources.accentColor).toBe('organization');
  });

  it('falls back when neither layer configures the token', () => {
    const r = resolveEventIdentity(null, null);
    expect(r.accentColor).toBe(IDENTITY_FALLBACKS.accentColor);
    expect(r.sources.accentColor).toBe('fallback');
  });

  it('resolves each token independently — a partial event override inherits the rest', () => {
    const r = resolveEventIdentity(
      { primaryColor: '#0a0a0a', accentColor: '#0b0b0b', darkBg: '#0c0c0c' },
      { accentColor: '#ffffff' }
    );
    expect(r.primaryColor).toBe('#0a0a0a');
    expect(r.sources.primaryColor).toBe('organization');
    expect(r.accentColor).toBe('#ffffff');
    expect(r.sources.accentColor).toBe('event');
    expect(r.darkBg).toBe('#0c0c0c');
    expect(r.sources.darkBg).toBe('organization');
  });

  // An empty string is what a cleared form field submits. Treating it as an
  // override would let a blank input silently blank out an inherited brand.
  it.each(['', '   ', '\t\n'])('treats blank %j as absent, not as an override', (blank) => {
    const r = resolveEventIdentity({ accentColor: '#111111' }, { accentColor: blank });
    expect(r.accentColor).toBe('#111111');
    expect(r.sources.accentColor).toBe('organization');
  });

  it('trims a configured value rather than passing whitespace through', () => {
    const r = resolveEventIdentity(null, { accentColor: '  #333333  ' });
    expect(r.accentColor).toBe('#333333');
  });

  it('never returns null or empty for any token', () => {
    const r = resolveEventIdentity(null, null);
    for (const [key, value] of Object.entries(r)) {
      if (key === 'sources') continue;
      expect(value).toBeTruthy();
    }
  });


  // Grok review of PR #1050: the per-token tests only pinned accentColor, so a
  // copy-paste bug where font or buttonStyle read the wrong source would pass.
  // Give all five distinct values on both layers and assert each independently.
  it('resolves all five tokens from the correct layer, with no key crossover', () => {
    const org = {
      primaryColor: '#o11111',
      accentColor: '#o22222',
      darkBg: '#o33333',
      font: 'org-font',
      buttonStyle: 'rounded',
    };
    const event = {
      primaryColor: '#e11111',
      accentColor: null,
      darkBg: '#e33333',
      font: null,
      buttonStyle: 'square',
    };
    const r = resolveEventIdentity(org, event);

    expect(r.primaryColor).toBe('#e11111');
    expect(r.sources.primaryColor).toBe('event');
    expect(r.accentColor).toBe('#o22222');
    expect(r.sources.accentColor).toBe('organization');
    expect(r.darkBg).toBe('#e33333');
    expect(r.sources.darkBg).toBe('event');
    expect(r.font).toBe('org-font');
    expect(r.sources.font).toBe('organization');
    expect(r.buttonStyle).toBe('square');
    expect(r.sources.buttonStyle).toBe('event');
  });

  it('reports a source for every token, never a missing key', () => {
    const r = resolveEventIdentity(null, { accentColor: '#abcabc' });
    expect(Object.keys(r.sources).sort()).toEqual(
      ['accentColor', 'buttonStyle', 'darkBg', 'font', 'primaryColor'].sort()
    );
  });

  it('every fallback buttonStyle is a style the theme system can actually apply', () => {
    expect(Object.keys(BUTTON_STYLES)).toContain(IDENTITY_FALLBACKS.buttonStyle);
  });

  it('does not mutate its inputs', () => {
    const org = { accentColor: '#111111' };
    const event = { accentColor: null };
    const orgCopy = { ...org };
    const eventCopy = { ...event };
    resolveEventIdentity(org, event);
    expect(org).toEqual(orgCopy);
    expect(event).toEqual(eventCopy);
  });
});

describe('identityInputFromRecord', () => {
  it('maps the prefixed Prisma columns onto resolver tokens', () => {
    const input = identityInputFromRecord({
      themePrimaryColor: '#1',
      themeAccentColor: '#2',
      themeDarkBg: '#3',
      themeFont: 'lora',
      themeButtonStyle: 'ghost',
    });
    expect(input).toEqual({
      primaryColor: '#1',
      accentColor: '#2',
      darkBg: '#3',
      font: 'lora',
      buttonStyle: 'ghost',
    });
  });

  it('returns null for a missing record so the cascade just skips that layer', () => {
    expect(identityInputFromRecord(null)).toBeNull();
    expect(identityInputFromRecord(undefined)).toBeNull();
  });

  it('round-trips through the resolver', () => {
    const r = resolveEventIdentity(
      identityInputFromRecord({ themeAccentColor: '#abcabc' }),
      identityInputFromRecord({ themeAccentColor: null })
    );
    expect(r.accentColor).toBe('#abcabc');
    expect(r.sources.accentColor).toBe('organization');
  });
});

describe('isUnbranded', () => {
  it('is true only when every token fell through to the fallback', () => {
    expect(isUnbranded(resolveEventIdentity(null, null))).toBe(true);
  });

  it('is false as soon as any single token is configured', () => {
    expect(isUnbranded(resolveEventIdentity(null, { font: 'lora' }))).toBe(false);
    expect(isUnbranded(resolveEventIdentity({ font: 'lora' }, null))).toBe(false);
  });
});
