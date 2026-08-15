/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  applyHostedImageUrlInput,
  HOSTED_IMAGE_DATA_URI_REJECTION,
  HOSTED_IMAGE_SCRIPT_URI_REJECTION,
  hostedImageHint,
  hostedImageMaxBytes,
  hostedImageMaxMegabytes,
  hostedImageUrlRejection,
  isDataUri,
  isScriptUri,
} from '@/lib/hosted-image-field';
import { EVENT_IMAGE_LOGO_MAX_BYTES } from '@/lib/event-image-upload';

describe('hosted-image-field helpers (#1220)', () => {
  describe('scheme rejection', () => {
    it('detects data: URIs including padded and mixed-case schemes', () => {
      expect(isDataUri('data:image/png;base64,abc')).toBe(true);
      expect(isDataUri('  DATA:image/jpeg;base64,xx')).toBe(true);
      expect(isDataUri('https://cdn.example/logo.png')).toBe(false);
      expect(isDataUri('')).toBe(false);
    });

    it('detects javascript: URIs', () => {
      expect(isScriptUri('javascript:alert(1)')).toBe(true);
      expect(isScriptUri('  JavaScript:void(0)')).toBe(true);
      expect(isScriptUri('https://cdn.example/logo.png')).toBe(false);
    });

    it('rejects data: URIs with the #1209-class message', () => {
      expect(hostedImageUrlRejection('data:image/png;base64,abc')).toBe(
        HOSTED_IMAGE_DATA_URI_REJECTION
      );
    });

    it('rejects javascript: URIs', () => {
      expect(hostedImageUrlRejection('javascript:alert(1)')).toBe(
        HOSTED_IMAGE_SCRIPT_URI_REJECTION
      );
    });

    it('allows empty values (clear) and HTTPS pastes', () => {
      expect(hostedImageUrlRejection('')).toBeNull();
      expect(hostedImageUrlRejection('   ')).toBeNull();
      expect(
        hostedImageUrlRejection('https://utfs.io/f/hosted-logo')
      ).toBeNull();
    });
  });

  describe('applyHostedImageUrlInput', () => {
    const prior = 'https://utfs.io/f/existing-logo';

    it('keeps the prior value when a data: URI is pasted', () => {
      const result = applyHostedImageUrlInput(
        prior,
        'data:image/png;base64,iVBORw0KGgo='
      );
      expect(result).toEqual({
        value: prior,
        rejected: true,
        error: HOSTED_IMAGE_DATA_URI_REJECTION,
      });
    });

    it('keeps the prior value when a script URL is pasted', () => {
      const result = applyHostedImageUrlInput(prior, 'javascript:alert(1)');
      expect(result.rejected).toBe(true);
      expect(result.value).toBe(prior);
    });

    it('accepts an HTTPS paste and an explicit clear', () => {
      expect(
        applyHostedImageUrlInput(prior, 'https://cdn.example/new.png')
      ).toEqual({
        value: 'https://cdn.example/new.png',
        rejected: false,
      });
      expect(applyHostedImageUrlInput(prior, '')).toEqual({
        value: '',
        rejected: false,
      });
    });
  });

  describe('logo cap and hint (adoptable by banner/hero)', () => {
    it('defaults logo to 4MB and exposes 8MB for banner/hero', () => {
      expect(hostedImageMaxBytes('logo')).toBe(EVENT_IMAGE_LOGO_MAX_BYTES);
      expect(hostedImageMaxBytes('logo')).toBe(4 * 1024 * 1024);
      expect(hostedImageMaxMegabytes('banner')).toBe(8);
      expect(hostedImageMaxMegabytes('hero')).toBe(8);
    });

    it('names the allowlist and excludes SVG in the hint', () => {
      expect(hostedImageHint('logo')).toMatch(/PNG, JPG, or WebP/i);
      expect(hostedImageHint('logo')).toMatch(/4MB/);
      expect(hostedImageHint('logo')).toMatch(/SVG is not accepted/i);
      expect(hostedImageHint('banner')).toMatch(/8MB/);
    });
  });
});
