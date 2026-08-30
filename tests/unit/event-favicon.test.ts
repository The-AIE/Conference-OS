/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EVENT_ICON_SIZES,
  FAVICON_SIZE_32,
  FAVICON_SIZE_192,
  FAVICON_SIZE_512,
  absoluteFaviconSourceUrl,
  buildEventSegmentIcons,
  eventFaviconBackground,
  eventFaviconForeground,
  eventFaviconLetter,
  iconCornerRadius,
  isUsableFaviconSourceUrl,
  letterFontSizeForIcon,
  normalizeLogoOrPathInput,
  parseEventIconSizeId,
  resolveEventFaviconSource,
} from '@/lib/event-favicon';

const REPO_ROOT = path.resolve(__dirname, '../..');

function eventIconRoutePath(file: 'icon.tsx' | 'apple-icon.tsx'): string {
  return path.join(REPO_ROOT, 'src/app/events/[eventSlug]', file);
}

describe('eventFaviconLetter', () => {
  it('uses the first character uppercased', () => {
    expect(eventFaviconLetter('orbital summit')).toBe('O');
    expect(eventFaviconLetter('ai space jam')).toBe('A');
  });

  it('falls back to C when name is missing', () => {
    expect(eventFaviconLetter(null)).toBe('C');
    expect(eventFaviconLetter('')).toBe('C');
    expect(eventFaviconLetter('   ')).toBe('C');
  });
});

describe('isUsableFaviconSourceUrl', () => {
  it('accepts https/http absolute and site-relative paths', () => {
    expect(isUsableFaviconSourceUrl('https://cdn.example/logo.png')).toBe(true);
    expect(isUsableFaviconSourceUrl('http://localhost:3000/x.png')).toBe(true);
    expect(isUsableFaviconSourceUrl('/events/orbital/logo.svg')).toBe(true);
    expect(isUsableFaviconSourceUrl('/brand/space-jam-mark.svg')).toBe(true);
  });

  it('rejects empty, protocol-relative, and non-http schemes', () => {
    expect(isUsableFaviconSourceUrl(null)).toBe(false);
    expect(isUsableFaviconSourceUrl('')).toBe(false);
    expect(isUsableFaviconSourceUrl('//evil.example/x.png')).toBe(false);
    expect(isUsableFaviconSourceUrl('javascript:alert(1)')).toBe(false);
    expect(isUsableFaviconSourceUrl('not a url')).toBe(false);
  });
});

describe('absoluteFaviconSourceUrl', () => {
  const origin = 'https://demo.example';

  it('passes through absolute URLs', () => {
    expect(
      absoluteFaviconSourceUrl('https://cdn.example/logo.png', origin)
    ).toBe('https://cdn.example/logo.png');
  });

  it('joins site-relative paths to origin', () => {
    expect(absoluteFaviconSourceUrl('/brand/mark.svg', origin)).toBe(
      'https://demo.example/brand/mark.svg'
    );
  });

  it('returns null for unusable values', () => {
    expect(absoluteFaviconSourceUrl('//x.com/a.png', origin)).toBeNull();
    expect(absoluteFaviconSourceUrl(null, origin)).toBeNull();
  });
});

describe('resolveEventFaviconSource', () => {
  it('prefers explicit favicon over logo', () => {
    expect(
      resolveEventFaviconSource({
        logoUrl: 'https://cdn.example/logo.png',
        faviconUrl: 'https://cdn.example/mark.png',
      })
    ).toBe('https://cdn.example/mark.png');
  });

  it('falls back to logo when favicon unset', () => {
    expect(
      resolveEventFaviconSource({
        logoUrl: '/events/x/logo.svg',
        faviconUrl: null,
      })
    ).toBe('/events/x/logo.svg');
  });

  it('returns null when neither is usable', () => {
    expect(resolveEventFaviconSource({})).toBeNull();
    expect(
      resolveEventFaviconSource({ logoUrl: '//bad', faviconUrl: 'nope' })
    ).toBeNull();
  });
});

describe('theme color helpers', () => {
  it('accepts valid hex and defaults otherwise', () => {
    expect(eventFaviconBackground('#0b1426')).toBe('#0b1426');
    expect(eventFaviconBackground('navy')).toBe('#18181b');
    expect(eventFaviconForeground('#307fe2')).toBe('#307fe2');
    expect(eventFaviconForeground(null)).toBe('#ffffff');
  });
});

describe('parseEventIconSizeId', () => {
  it('accepts known sizes and defaults to 32', () => {
    expect(parseEventIconSizeId('32')).toBe(FAVICON_SIZE_32);
    expect(parseEventIconSizeId('192')).toBe(FAVICON_SIZE_192);
    expect(parseEventIconSizeId(512)).toBe(FAVICON_SIZE_512);
    expect(parseEventIconSizeId('nope')).toBe(FAVICON_SIZE_32);
    expect(parseEventIconSizeId(null)).toBe(FAVICON_SIZE_32);
  });

  it('exports the multi-size set used by generateImageMetadata', () => {
    expect([...EVENT_ICON_SIZES]).toEqual([32, 192, 512]);
  });
});

describe('normalizeLogoOrPathInput', () => {
  it('classifies empty, path, and absolute', () => {
    expect(normalizeLogoOrPathInput('')).toEqual({ kind: 'empty' });
    expect(normalizeLogoOrPathInput('  ')).toEqual({ kind: 'empty' });
    expect(normalizeLogoOrPathInput('/brand/x.svg')).toEqual({
      kind: 'path',
      value: '/brand/x.svg',
    });
    expect(normalizeLogoOrPathInput('https://cdn.example/a.png')).toEqual({
      kind: 'absolute',
      value: 'https://cdn.example/a.png',
    });
  });
});

describe('layout helpers', () => {
  it('scales font and radius with edge size', () => {
    expect(letterFontSizeForIcon(32)).toBeGreaterThanOrEqual(12);
    expect(letterFontSizeForIcon(512)).toBeGreaterThan(letterFontSizeForIcon(32));
    expect(iconCornerRadius(32)).toBeGreaterThanOrEqual(4);
    expect(iconCornerRadius(180)).toBeGreaterThan(iconCornerRadius(32));
  });
});

describe('buildEventSegmentIcons (#843)', () => {
  it('points each demo event at its own icon routes (not org mark)', () => {
    const jam = buildEventSegmentIcons('ai-space-jam');
    const orbital = buildEventSegmentIcons('orbital-summit-2026');

    expect(jam.icon.map((i) => i.url)).toEqual([
      '/events/ai-space-jam/icon/32',
      '/events/ai-space-jam/icon/192',
      '/events/ai-space-jam/icon/512',
    ]);
    expect(jam.apple[0]?.url).toBe('/events/ai-space-jam/apple-icon');
    expect(jam.shortcut[0]?.url).toBe('/events/ai-space-jam/icon/32');

    expect(orbital.icon.map((i) => i.url)).toEqual([
      '/events/orbital-summit-2026/icon/32',
      '/events/orbital-summit-2026/icon/192',
      '/events/orbital-summit-2026/icon/512',
    ]);
    expect(orbital.apple[0]?.url).toBe(
      '/events/orbital-summit-2026/apple-icon'
    );

    // Served <link rel="icon"> must differ between events.
    expect(jam.icon[0]?.url).not.toBe(orbital.icon[0]?.url);
    for (const icons of [jam, orbital]) {
      for (const entry of [...icons.icon, ...icons.apple, ...icons.shortcut]) {
        expect(entry.url).not.toContain('/brand/');
        expect(entry.url).not.toContain('space-jam-mark');
      }
    }
  });

  it('covers all generateImageMetadata sizes with png type', () => {
    const icons = buildEventSegmentIcons('demo');
    expect(icons.icon).toHaveLength(EVENT_ICON_SIZES.length);
    for (const edge of EVENT_ICON_SIZES) {
      const hit = icons.icon.find((i) => i.url.endsWith(`/icon/${edge}`));
      expect(hit?.sizes).toBe(`${edge}x${edge}`);
      expect(hit?.type).toBe('image/png');
    }
  });

  it('rejects empty or path-breaking slugs', () => {
    expect(() => buildEventSegmentIcons('')).toThrow(/invalid eventSlug/);
    expect(() => buildEventSegmentIcons('  ')).toThrow(/invalid eventSlug/);
    expect(() => buildEventSegmentIcons('../evil')).toThrow(/invalid eventSlug/);
    expect(() => buildEventSegmentIcons('a/b')).toThrow(/invalid eventSlug/);
  });

  it('does not emit Next route-group hashed metadata paths (#1752)', () => {
    const icons = buildEventSegmentIcons('orbital-summit-2026');
    for (const entry of [...icons.icon, ...icons.apple, ...icons.shortcut]) {
      expect(entry.url).not.toMatch(/icon-[0-9a-z]{6}/);
      expect(entry.url).not.toMatch(/apple-icon-[0-9a-z]{6}/);
    }
  });
});

describe('event icon metadata file placement (#1752)', () => {
  it('keeps icon.tsx and apple-icon.tsx outside any route group', () => {
    const files = ['icon.tsx', 'apple-icon.tsx'] as const;
    for (const file of files) {
      const abs = eventIconRoutePath(file);
      expect(existsSync(abs), abs).toBe(true);
      const rel = path.relative(REPO_ROOT, abs);
      const grouped = rel.split(path.sep).some((seg) => /^\(.*\)$/.test(seg));
      expect(grouped, rel).toBe(false);
      const body = readFileSync(abs, 'utf8');
      expect(body).toMatch(/export const runtime = 'nodejs'/);
    }

    expect(
      existsSync(
        path.join(REPO_ROOT, 'src/app/(public)/events/[eventSlug]/icon.tsx')
      )
    ).toBe(false);
    expect(
      existsSync(
        path.join(
          REPO_ROOT,
          'src/app/(public)/events/[eventSlug]/apple-icon.tsx'
        )
      )
    ).toBe(false);
  });

  it('Branding preview uses buildEventSegmentIcons instead of a second URL', () => {
    const branding = readFileSync(
      path.join(
        REPO_ROOT,
        'src/app/(admin)/organizer/events/[slug]/settings/sections/branding.tsx'
      ),
      'utf8'
    );
    expect(branding).toContain('buildEventSegmentIcons');
    expect(branding).not.toMatch(/`\/events\/\$\{event\.slug\}\/icon\/32`/);
    expect(branding).not.toMatch(/`\/events\/\$\{event\.slug\}\/apple-icon`/);
  });
});
