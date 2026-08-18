/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  ORGANIZATION_SIZZLE_POSTER_MAX_BYTES,
  ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES,
  isAllowedSizzleVideoContentType,
  isAllowedSizzleVideoSize,
  isInlinedMediaPayload,
  isOrganizationSizzleKind,
  validateOrganizationMediaUploadCandidate,
} from '@/lib/organization-media-upload';
import { EVENT_IMAGE_LOGO_MAX_BYTES } from '@/lib/event-image-upload';

describe('organization-media-upload helpers (#1212)', () => {
  describe('content-type allowlist', () => {
    it('accepts mp4 / webm / quicktime only for video', () => {
      expect(isAllowedSizzleVideoContentType('video/mp4')).toBe(true);
      expect(isAllowedSizzleVideoContentType('video/webm')).toBe(true);
      expect(isAllowedSizzleVideoContentType('video/quicktime')).toBe(true);
      expect(isAllowedSizzleVideoContentType('VIDEO/MP4')).toBe(true);
    });

    it('rejects images, SVG, and other types as sizzle video', () => {
      expect(isAllowedSizzleVideoContentType('image/png')).toBe(false);
      expect(isAllowedSizzleVideoContentType('image/svg+xml')).toBe(false);
      expect(isAllowedSizzleVideoContentType('video/*')).toBe(false);
      expect(isAllowedSizzleVideoContentType('application/pdf')).toBe(false);
      expect(isAllowedSizzleVideoContentType('')).toBe(false);
    });
  });

  describe('size caps', () => {
    it('poster matches the 4MB logo cap; video is 32MB', () => {
      expect(ORGANIZATION_SIZZLE_POSTER_MAX_BYTES).toBe(EVENT_IMAGE_LOGO_MAX_BYTES);
      expect(ORGANIZATION_SIZZLE_POSTER_MAX_BYTES).toBe(4 * 1024 * 1024);
      expect(ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES).toBe(32 * 1024 * 1024);
    });

    it('rejects zero, negative, and over-cap video sizes', () => {
      expect(isAllowedSizzleVideoSize(0)).toBe(false);
      expect(isAllowedSizzleVideoSize(-1)).toBe(false);
      expect(
        isAllowedSizzleVideoSize(ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES + 1)
      ).toBe(false);
      expect(isAllowedSizzleVideoSize(12 * 1024 * 1024)).toBe(true);
      expect(isAllowedSizzleVideoSize(ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES)).toBe(
        true
      );
    });
  });

  describe('validateOrganizationMediaUploadCandidate', () => {
    it('accepts a valid poster image', () => {
      expect(
        validateOrganizationMediaUploadCandidate(
          [{ name: 'poster.webp', size: 2048, type: 'image/webp' }],
          'poster'
        )
      ).toEqual({ ok: true });
    });

    it('accepts a valid sizzle video', () => {
      expect(
        validateOrganizationMediaUploadCandidate(
          [{ name: 'sizzle.mp4', size: 12 * 1024 * 1024, type: 'video/mp4' }],
          'video'
        )
      ).toEqual({ ok: true });
    });

    it('rejects a wrong-typed poster with a usable error', () => {
      const result = validateOrganizationMediaUploadCandidate(
        [{ name: 'x.svg', size: 100, type: 'image/svg+xml' }],
        'poster'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/not allowed/i);
      }
    });

    it('rejects a wrong-typed video with a usable error naming the allowlist', () => {
      const result = validateOrganizationMediaUploadCandidate(
        [{ name: 'clip.png', size: 1024, type: 'image/png' }],
        'video'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/not allowed/i);
        expect(result.error).toMatch(/MP4|WebM|MOV/i);
      }
    });

    it('rejects an oversized poster with a usable error', () => {
      const result = validateOrganizationMediaUploadCandidate(
        [
          {
            name: 'huge.png',
            size: ORGANIZATION_SIZZLE_POSTER_MAX_BYTES + 1,
            type: 'image/png',
          },
        ],
        'poster'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/byte/i);
      }
    });

    it('rejects an oversized video with a usable error', () => {
      const result = validateOrganizationMediaUploadCandidate(
        [
          {
            name: 'huge.mp4',
            size: ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES + 1,
            type: 'video/mp4',
          },
        ],
        'video'
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/byte/i);
      }
    });

    it('rejects empty and multi-file video batches', () => {
      expect(validateOrganizationMediaUploadCandidate([], 'video').ok).toBe(
        false
      );
      expect(
        validateOrganizationMediaUploadCandidate(
          [
            { name: 'a.mp4', size: 10, type: 'video/mp4' },
            { name: 'b.mp4', size: 10, type: 'video/mp4' },
          ],
          'video'
        ).ok
      ).toBe(false);
    });
  });

  describe('isInlinedMediaPayload — data URI / base64 must never persist', () => {
    it('flags data: URIs and base64 payloads', () => {
      expect(
        isInlinedMediaPayload('data:image/webp;base64,UklGRpzMAwBXRUJQVlA4')
      ).toBe(true);
      expect(
        isInlinedMediaPayload('data:video/mp4;base64,AAAAIGZ0eXBpc29t')
      ).toBe(true);
      expect(isInlinedMediaPayload('  DATA:image/png;base64,iVBOR')).toBe(true);
    });

    it('allows hosted https URLs and site-relative paths', () => {
      expect(isInlinedMediaPayload('https://utfs.io/f/sizzle-ok')).toBe(false);
      expect(isInlinedMediaPayload('/events/ai-space-jam/sizzle.mp4')).toBe(
        false
      );
      expect(isInlinedMediaPayload('')).toBe(false);
    });
  });

  describe('isOrganizationSizzleKind', () => {
    it('accepts only poster/video', () => {
      expect(isOrganizationSizzleKind('poster')).toBe(true);
      expect(isOrganizationSizzleKind('video')).toBe(true);
      expect(isOrganizationSizzleKind('logo')).toBe(false);
    });
  });
});
