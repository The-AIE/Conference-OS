/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  BUG_REPORT_SCREENSHOT_MAX_BYTES,
  isAllowedBugReportScreenshotContentType,
  isAllowedBugReportScreenshotSize,
  validateBugReportScreenshotUploadCandidate,
} from '@/lib/bug-report-screenshot-upload';

describe('bug-report-screenshot-upload helpers (#1191)', () => {
  describe('content-type allowlist', () => {
    it('accepts png / jpeg / gif / webp', () => {
      expect(isAllowedBugReportScreenshotContentType('image/png')).toBe(true);
      expect(isAllowedBugReportScreenshotContentType('image/jpeg')).toBe(true);
      expect(isAllowedBugReportScreenshotContentType('image/gif')).toBe(true);
      expect(isAllowedBugReportScreenshotContentType('image/webp')).toBe(true);
      expect(isAllowedBugReportScreenshotContentType('IMAGE/PNG')).toBe(true);
    });

    it('rejects SVG (XSS vector), PDF, and other types', () => {
      expect(isAllowedBugReportScreenshotContentType('image/svg+xml')).toBe(
        false
      );
      expect(isAllowedBugReportScreenshotContentType('application/pdf')).toBe(
        false
      );
      expect(isAllowedBugReportScreenshotContentType('image/*')).toBe(false);
      expect(isAllowedBugReportScreenshotContentType('')).toBe(false);
    });
  });

  describe('size cap', () => {
    it('is 8MB (consistent with other image routes)', () => {
      expect(BUG_REPORT_SCREENSHOT_MAX_BYTES).toBe(8 * 1024 * 1024);
    });

    it('rejects zero, negative, and over-cap sizes', () => {
      expect(isAllowedBugReportScreenshotSize(0)).toBe(false);
      expect(isAllowedBugReportScreenshotSize(-1)).toBe(false);
      expect(
        isAllowedBugReportScreenshotSize(BUG_REPORT_SCREENSHOT_MAX_BYTES + 1)
      ).toBe(false);
      expect(isAllowedBugReportScreenshotSize(1024)).toBe(true);
      expect(
        isAllowedBugReportScreenshotSize(BUG_REPORT_SCREENSHOT_MAX_BYTES)
      ).toBe(true);
    });
  });

  describe('validateBugReportScreenshotUploadCandidate', () => {
    it('rejects empty and multi-file batches', () => {
      expect(validateBugReportScreenshotUploadCandidate([]).ok).toBe(false);
      expect(
        validateBugReportScreenshotUploadCandidate([
          { name: 'a.png', size: 10, type: 'image/png' },
          { name: 'b.png', size: 10, type: 'image/png' },
        ]).ok
      ).toBe(false);
    });

    it('rejects SVG and oversized files before presign', () => {
      const svg = validateBugReportScreenshotUploadCandidate([
        { name: 'x.svg', size: 200, type: 'image/svg+xml' },
      ]);
      expect(svg.ok).toBe(false);

      const big = validateBugReportScreenshotUploadCandidate([
        {
          name: 'big.png',
          size: BUG_REPORT_SCREENSHOT_MAX_BYTES + 1,
          type: 'image/png',
        },
      ]);
      expect(big.ok).toBe(false);
    });

    it('accepts a valid single image', () => {
      const ok = validateBugReportScreenshotUploadCandidate([
        { name: 'shot.webp', size: 4096, type: 'image/webp' },
      ]);
      expect(ok).toEqual({ ok: true });
    });
  });
});
