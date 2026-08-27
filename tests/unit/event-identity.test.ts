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
      if (key === 'sources' || key === 'invalidLevels') continue;
      expect(value).toBeTruthy();
    }
  });


  // Grok review of PR #1050: the per-token tests only pinned accentColor, so a
  // copy-paste bug where font or buttonStyle read the wrong source would pass.
  // Give all five distinct *valid* values on both layers and assert each
  // independently. (Pre-#1463 this fixture used `#o11111` / `org-font`, which
  // are not valid tokens — validity-aware pick() would fail it for the
  // wrong reason.)
  it('resolves all five tokens from the correct layer, with no key crossover', () => {
    const org = {
      primaryColor: '#111111',
      accentColor: '#222222',
      darkBg: '#333333',
      font: 'inter',
      buttonStyle: 'rounded',
    };
    const event = {
      primaryColor: '#aaaaaa',
      accentColor: null,
      darkBg: '#cccccc',
      font: null,
      buttonStyle: 'square',
    };
    const r = resolveEventIdentity(org, event);

    expect(r.primaryColor).toBe('#aaaaaa');
    expect(r.sources.primaryColor).toBe('event');
    expect(r.accentColor).toBe('#222222');
    expect(r.sources.accentColor).toBe('organization');
    expect(r.darkBg).toBe('#cccccc');
    expect(r.sources.darkBg).toBe('event');
    expect(r.font).toBe('inter');
    expect(r.sources.font).toBe('organization');
    expect(r.buttonStyle).toBe('square');
    expect(r.sources.buttonStyle).toBe('event');
    expect(r.invalidLevels).toEqual({});
  });

  it('skips an invalid event hex and takes the valid organization value', () => {
    const r = resolveEventIdentity(
      { primaryColor: '#8b0000' },
      { primaryColor: 'not-a-hex' }
    );
    expect(r.primaryColor).toBe('#8b0000');
    expect(r.sources.primaryColor).toBe('organization');
    expect(r.invalidLevels.primaryColor).toEqual(['event']);
  });

  it('falls to the product default when both event and organization hexes are invalid', () => {
    const r = resolveEventIdentity(
      { primaryColor: 'also-bad' },
      { primaryColor: 'not-a-hex' }
    );
    expect(r.primaryColor).toBe(IDENTITY_FALLBACKS.primaryColor);
    expect(r.sources.primaryColor).toBe('fallback');
    expect(r.invalidLevels.primaryColor).toEqual(['event', 'organization']);
  });

  it('skips an invalid event font and takes the valid organization font', () => {
    const r = resolveEventIdentity(
      { font: 'inter' },
      { font: 'comic-sans-forever' }
    );
    expect(r.font).toBe('inter');
    expect(r.sources.font).toBe('organization');
    expect(r.invalidLevels.font).toEqual(['event']);
  });

  it('falls to the product default when both event and organization fonts are invalid', () => {
    const r = resolveEventIdentity(
      { font: 'org-font' },
      { font: 'comic-sans-forever' }
    );
    expect(r.font).toBe(IDENTITY_FALLBACKS.font);
    expect(r.sources.font).toBe('fallback');
    expect(r.invalidLevels.font).toEqual(['event', 'organization']);
  });

  it('skips an invalid event buttonStyle and takes the valid organization style', () => {
    const r = resolveEventIdentity(
      { buttonStyle: 'rounded' },
      { buttonStyle: 'blobby' }
    );
    expect(r.buttonStyle).toBe('rounded');
    expect(r.sources.buttonStyle).toBe('organization');
    expect(r.invalidLevels.buttonStyle).toEqual(['event']);
  });

  it('falls to the product default when both event and organization buttonStyles are invalid', () => {
    const r = resolveEventIdentity(
      { buttonStyle: 'ghost' },
      { buttonStyle: 'blobby' }
    );
    expect(r.buttonStyle).toBe(IDENTITY_FALLBACKS.buttonStyle);
    expect(r.sources.buttonStyle).toBe('fallback');
    expect(r.invalidLevels.buttonStyle).toEqual(['event', 'organization']);
  });

  it('records only organization when the event value is absent and the org value is invalid', () => {
    const r = resolveEventIdentity(
      { primaryColor: 'not-a-hex' },
      { primaryColor: null }
    );
    expect(r.primaryColor).toBe(IDENTITY_FALLBACKS.primaryColor);
    expect(r.sources.primaryColor).toBe('fallback');
    expect(r.invalidLevels.primaryColor).toEqual(['organization']);
  });

  it('rejects prototype-inherited font and buttonStyle names as invalid, not as keys', () => {
    const r = resolveEventIdentity(
      { font: 'constructor', buttonStyle: null },
      { font: null, buttonStyle: 'toString' }
    );
    expect(r.font).toBe(IDENTITY_FALLBACKS.font);
    expect(r.sources.font).toBe('fallback');
    expect(r.invalidLevels.font).toEqual(['organization']);
    expect(r.buttonStyle).toBe(IDENTITY_FALLBACKS.buttonStyle);
    expect(r.sources.buttonStyle).toBe('fallback');
    expect(r.invalidLevels.buttonStyle).toEqual(['event']);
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

  it('is true when every configured value was invalid and the cascade bottomed out at fallback', () => {
    const identity = resolveEventIdentity(
      {
        primaryColor: 'not-hex',
        accentColor: 'also-bad',
        darkBg: 'nope',
        font: 'not-a-font',
        buttonStyle: 'not-a-style',
      },
      {
        primaryColor: 'still-bad',
        accentColor: 'no',
        darkBg: 'no',
        font: 'constructor',
        buttonStyle: 'toString',
      }
    );
    expect(isUnbranded(identity)).toBe(true);
  });
});
