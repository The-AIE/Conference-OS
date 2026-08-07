/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  EVENT_IMAGE_BANNER_HERO_MAX_BYTES,
  EVENT_IMAGE_LOGO_MAX_BYTES,
  isAllowedEventImageContentType,
  isAllowedEventImageSize,
  isEventImageKind,
  maxBytesForEventImageKind,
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
    });
  });
});
