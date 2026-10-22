/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  EMPTY_SITE_ANNOUNCEMENT,
  contrastRatio,
  hasAnnouncementContent,
  parseSiteAnnouncementPatch,
  resolveAnnouncementColors,
  validateAnnouncementResult,
  PRESET_COLORS,
  ANNOUNCEMENT_MIN_CONTRAST,
} from '@/lib/site-announcement';

describe('site announcement validation', () => {
  it('every preset meets the contrast floor', () => {
    for (const [name, { background, text }] of Object.entries(PRESET_COLORS)) {
      expect(contrastRatio(background, text), name).toBeGreaterThanOrEqual(ANNOUNCEMENT_MIN_CONTRAST);
    }
  });

  it('white on the orange preset would fail, which is why the preset uses dark text', () => {
    expect(contrastRatio('#EF8B39', '#FFFFFF')).toBeLessThan(ANNOUNCEMENT_MIN_CONTRAST);
  });

  it('returns only the keys that were sent and clears blanks to null', () => {
    const parsed = parseSiteAnnouncementPatch({ headline: '  Hello ', message: '', align: 'LEFT' });
    expect(parsed).toEqual({ ok: true, value: { headline: 'Hello', message: null, align: 'LEFT' } });
  });

  it('rejects over-long text, bad enums, bad colors, and unsafe links', () => {
    expect(parseSiteAnnouncementPatch({ headline: 'x'.repeat(81) }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ linkHref: 'https://example.com/' + 'a'.repeat(2048) }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ preset: 'RED' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ align: 'RIGHT' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ enabled: 'yes' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ backgroundColor: 'orange' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ linkHref: 'javascript:alert(1)' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ linkHref: 'http://example.com' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ linkHref: '#' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ linkHref: 'mailto:a@b.co' }).ok).toBe(false);
    expect(parseSiteAnnouncementPatch({ linkHref: '/no-such-page-xyz' }).ok).toBe(false);
  });

  it('accepts a local path and an https link, and uppercases hex colors', () => {
    expect(parseSiteAnnouncementPatch({ linkHref: '/events/all-things-ai-2027' })).toEqual({
      ok: true,
      value: { linkHref: '/events/all-things-ai-2027' },
    });
    expect(parseSiteAnnouncementPatch({ linkHref: 'https://example.com/x' }).ok).toBe(true);
    expect(parseSiteAnnouncementPatch({ textColor: '#0f172a' })).toEqual({ ok: true, value: { textColor: '#0F172A' } });
  });

  it('checks the merged result: link pair, text when enabled, custom contrast', () => {
    const base = { ...EMPTY_SITE_ANNOUNCEMENT };
    expect(validateAnnouncementResult(base)).toBeNull();
    expect(validateAnnouncementResult({ ...base, linkHref: '/sponsors' })).toMatch(/together/);
    expect(validateAnnouncementResult({ ...base, enabled: true })).toMatch(/needs a headline/);
    expect(validateAnnouncementResult({ ...base, enabled: true, headline: 'Hi' })).toBeNull();
    expect(validateAnnouncementResult({ ...base, preset: 'CUSTOM' })).toMatch(/CUSTOM needs/);
    expect(
      validateAnnouncementResult({ ...base, preset: 'CUSTOM', backgroundColor: '#EF8B39', textColor: '#FFFFFF' })
    ).toMatch(/contrast/);
    expect(
      validateAnnouncementResult({ ...base, preset: 'CUSTOM', backgroundColor: '#000000', textColor: '#FFFFFF' })
    ).toBeNull();
  });

  it('resolves preset colors, custom colors, and falls back when custom is incomplete', () => {
    expect(resolveAnnouncementColors({ preset: 'NAVY', backgroundColor: null, textColor: null })).toEqual(PRESET_COLORS.NAVY);
    expect(resolveAnnouncementColors({ preset: 'CUSTOM', backgroundColor: '#112233', textColor: '#FFFFFF' })).toEqual({
      background: '#112233',
      text: '#FFFFFF',
    });
    expect(resolveAnnouncementColors({ preset: 'CUSTOM', backgroundColor: null, textColor: null })).toEqual(PRESET_COLORS.ORANGE);
  });

  it('shows only when enabled with some text', () => {
    expect(hasAnnouncementContent({ ...EMPTY_SITE_ANNOUNCEMENT, headline: 'x' })).toBe(false);
    expect(hasAnnouncementContent({ ...EMPTY_SITE_ANNOUNCEMENT, enabled: true })).toBe(false);
    expect(hasAnnouncementContent({ ...EMPTY_SITE_ANNOUNCEMENT, enabled: true, detail: 'x' })).toBe(true);
  });
});
