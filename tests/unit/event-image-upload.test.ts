/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  EVENT_IMAGE_BANNER_HERO_MAX_BYTES,
  EVENT_IMAGE_INLINE_BASE64_MAX_BYTES,
  EVENT_IMAGE_LOGO_MAX_BYTES,
  isAllowedEventImageContentType,
  isAllowedEventImageSize,
  isEventImageFieldKind,
  isEventImageKind,
  maxBytesForEventImageField,
  maxBytesForEventImageKind,
  sniffAllowedEventImageType,
  validateEventImageBytes,
  validateEventImageUploadCandidate,
} from '@/lib/event-image-upload';

describe('event-image-upload helpers (#1099)', () => {
  describe('content-type allowlist', () => {
    it('accepts png / jpeg / webp only', () => {
      expect(isAllowedEventImageContentType('image/png')).toBe(true);
      expect(isAllowedEventImageContentType('image/jpeg')).toBe(true);
      expect(isAllowedEventImageContentType('image/webp')).toBe(true);
      expect(isAllowedEventImageContentType('IMAGE/PNG')).toBe(true);
    });

    it('rejects SVG (XSS vector) and other types', () => {
      expect(isAllowedEventImageContentType('image/svg+xml')).toBe(false);
      expect(isAllowedEventImageContentType('image/gif')).toBe(false);
      expect(isAllowedEventImageContentType('application/pdf')).toBe(false);
      expect(isAllowedEventImageContentType('image/*')).toBe(false);
      expect(isAllowedEventImageContentType('')).toBe(false);
    });
  });

  describe('per-kind size caps', () => {
    it('logo is 4MB; banner and hero are 8MB', () => {
      expect(maxBytesForEventImageKind('logo')).toBe(EVENT_IMAGE_LOGO_MAX_BYTES);
      expect(maxBytesForEventImageKind('banner')).toBe(
        EVENT_IMAGE_BANNER_HERO_MAX_BYTES
      );
      expect(maxBytesForEventImageKind('hero')).toBe(
        EVENT_IMAGE_BANNER_HERO_MAX_BYTES
      );
      expect(EVENT_IMAGE_LOGO_MAX_BYTES).toBe(4 * 1024 * 1024);
      expect(EVENT_IMAGE_BANNER_HERO_MAX_BYTES).toBe(8 * 1024 * 1024);
    });

    it('rejects zero, negative, and over-cap sizes', () => {
      expect(isAllowedEventImageSize('logo', 0)).toBe(false);
      expect(isAllowedEventImageSize('logo', -1)).toBe(false);
      expect(isAllowedEventImageSize('logo', EVENT_IMAGE_LOGO_MAX_BYTES + 1)).toBe(
        false
      );
      expect(
        isAllowedEventImageSize('banner', EVENT_IMAGE_BANNER_HERO_MAX_BYTES + 1)
      ).toBe(false);
      expect(isAllowedEventImageSize('logo', 1024)).toBe(true);
      expect(
        isAllowedEventImageSize('hero', EVENT_IMAGE_BANNER_HERO_MAX_BYTES)
      ).toBe(true);
    });

    it('a 5MB file is valid for banner/hero but not logo', () => {
      const fiveMb = 5 * 1024 * 1024;
      expect(isAllowedEventImageSize('banner', fiveMb)).toBe(true);
      expect(isAllowedEventImageSize('hero', fiveMb)).toBe(true);
      expect(isAllowedEventImageSize('logo', fiveMb)).toBe(false);
    });
  });

  describe('validateEventImageUploadCandidate', () => {
    it('rejects empty and multi-file batches', () => {
      expect(validateEventImageUploadCandidate([], 'banner').ok).toBe(false);
      expect(
        validateEventImageUploadCandidate(
          [
            { name: 'a.png', size: 10, type: 'image/png' },
            { name: 'b.png', size: 10, type: 'image/png' },
          ],
          'banner'
        ).ok
      ).toBe(false);
    });

    it('rejects disallowed content types with a clear error', () => {
      const result = validateEventImageUploadCandidate(
        [{ name: 'x.svg', size: 100, type: 'image/svg+xml' }],
        'logo'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/not allowed/i);
      }
    });

    it('rejects oversized logo files', () => {
      const result = validateEventImageUploadCandidate(
        [
          {
            name: 'big.png',
            size: EVENT_IMAGE_LOGO_MAX_BYTES + 1,
            type: 'image/png',
          },
        ],
        'logo'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/byte/i);
      }
    });

    it('accepts a valid banner candidate', () => {
      const result = validateEventImageUploadCandidate(
        [{ name: 'banner.webp', size: 2048, type: 'image/webp' }],
        'banner'
      );
      expect(result).toEqual({ ok: true });
    });
  });

  describe('isEventImageKind', () => {
    it('accepts only banner/logo/hero', () => {
      expect(isEventImageKind('banner')).toBe(true);
      expect(isEventImageKind('logo')).toBe(true);
      expect(isEventImageKind('hero')).toBe(true);
      expect(isEventImageKind('avatar')).toBe(false);
      expect(isEventImageKind('heroPoster')).toBe(false);
      expect(isEventImageKind('sizzlePoster')).toBe(false);
    });
  });
});

const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

describe('validateEventImageBytes (#2278)', () => {
  it('caps hero, heroPoster, banner, and sizzlePoster at 8MB and logo at 4MB', () => {
    expect(EVENT_IMAGE_INLINE_BASE64_MAX_BYTES).toBe(3 * 1024 * 1024);
    for (const kind of ['hero', 'heroPoster', 'banner', 'sizzlePoster'] as const) {
      expect(maxBytesForEventImageField(kind)).toBe(EVENT_IMAGE_BANNER_HERO_MAX_BYTES);
      expect(isEventImageFieldKind(kind)).toBe(true);
    }
    expect(maxBytesForEventImageField('logo')).toBe(EVENT_IMAGE_LOGO_MAX_BYTES);
  });

  it('accepts sniffed png, jpeg, and webp and rejects SVG and a declared mismatch', () => {
    expect(sniffAllowedEventImageType(PNG)).toBe('image/png');
    expect(sniffAllowedEventImageType(JPEG)).toBe('image/jpeg');
    expect(sniffAllowedEventImageType(WEBP)).toBe('image/webp');
    expect(validateEventImageBytes({ kind: 'hero', bytes: PNG }).ok).toBe(true);
    expect(
      validateEventImageBytes({
        kind: 'hero',
        bytes: PNG,
        declaredContentType: 'image/png; charset=binary',
      })
    ).toEqual({ ok: true, contentType: 'image/png' });

    const svg = Uint8Array.from(Buffer.from('<svg><script>alert(1)</script></svg>'));
    const svgResult = validateEventImageBytes({
      kind: 'banner',
      bytes: svg,
      declaredContentType: 'image/svg+xml',
    });
    expect(svgResult.ok).toBe(false);

    const mismatch = validateEventImageBytes({
      kind: 'logo',
      bytes: PNG,
      declaredContentType: 'image/jpeg',
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error).toMatch(/does not match/);

    const garbage = validateEventImageBytes({
      kind: 'hero',
      bytes: Uint8Array.from(Buffer.from('not-an-image')),
      declaredContentType: 'image/jpeg',
    });
    expect(garbage.ok).toBe(false);
  });

  it('rejects an over-cap payload even when the magic bytes are a real PNG', () => {
    const over = new Uint8Array(EVENT_IMAGE_LOGO_MAX_BYTES + 1);
    over.set(PNG);
    const result = validateEventImageBytes({ kind: 'logo', bytes: over });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/4194305|byte cap/);
  });
});
