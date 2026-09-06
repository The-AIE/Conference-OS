/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  TESTIMONIAL_MEDIA_MAX_BYTES,
  TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES,
  isAllowedTestimonialMediaContentType,
  isAllowedTestimonialMediaSize,
  isAllowedTestimonialMediaUrl,
  validateTestimonialMediaUploadCandidate,
} from '@/lib/testimonial-media-upload';

describe('testimonial media upload policy (#1854 Packet A)', () => {
  it('declares only the four approved exact MIME routes at the 32 MiB cap', () => {
    expect(Object.keys(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES)).toEqual([
      'video/mp4',
      'video/webm',
      'video/quicktime',
      'text/vtt',
    ]);
    expect(Object.values(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES)).toEqual(
      Array.from({ length: 4 }, () => ({
        maxFileSize: '32MB',
        maxFileCount: 1,
      })),
    );
    expect(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES).not.toHaveProperty('video');
    expect(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES).not.toHaveProperty('text');
    expect(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES).not.toHaveProperty('blob');
    expect(TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES).not.toHaveProperty('*');
  });

  it.each(['video/mp4', 'video/webm', 'video/quicktime', 'text/vtt'])(
    'accepts the exact approved content type %s',
    (contentType) => {
      expect(isAllowedTestimonialMediaContentType(contentType)).toBe(true);
      expect(isAllowedTestimonialMediaContentType(` ${contentType.toUpperCase()} `)).toBe(
        true,
      );
    },
  );

  it.each([
    '',
    'video',
    'video/*',
    'text',
    'text/*',
    'text/plain',
    'application/octet-stream',
    'image/svg+xml',
    'video/mp4; codecs=h264',
  ])('rejects broad or unapproved content type %j', (contentType) => {
    expect(isAllowedTestimonialMediaContentType(contentType)).toBe(false);
  });

  it('requires a finite positive size no larger than 32 MiB', () => {
    expect(TESTIMONIAL_MEDIA_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(isAllowedTestimonialMediaSize(1)).toBe(true);
    expect(isAllowedTestimonialMediaSize(TESTIMONIAL_MEDIA_MAX_BYTES)).toBe(true);
    for (const size of [
      0,
      -1,
      TESTIMONIAL_MEDIA_MAX_BYTES + 1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(isAllowedTestimonialMediaSize(size)).toBe(false);
    }
  });

  it('validates exactly one candidate with the shared MIME and byte policy', () => {
    expect(validateTestimonialMediaUploadCandidate([])).toEqual(
      expect.objectContaining({ ok: false }),
    );
    expect(
      validateTestimonialMediaUploadCandidate([
        { name: 'one.mp4', size: 1, type: 'video/mp4' },
        { name: 'two.vtt', size: 1, type: 'text/vtt' },
      ]),
    ).toEqual(expect.objectContaining({ ok: false }));
    expect(
      validateTestimonialMediaUploadCandidate([
        { name: 'captions.vtt', size: 1024, type: 'text/vtt' },
      ]),
    ).toEqual({ ok: true });
    expect(
      validateTestimonialMediaUploadCandidate([
        { name: 'wildcard', size: 1024, type: 'video/*' },
      ]),
    ).toEqual(expect.objectContaining({ ok: false }));
    expect(
      validateTestimonialMediaUploadCandidate([
        { name: 'infinite.mp4', size: Number.POSITIVE_INFINITY, type: 'video/mp4' },
      ]),
    ).toEqual(expect.objectContaining({ ok: false }));
  });

  it('accepts only repository-approved UploadThing HTTPS URL families', () => {
    expect(isAllowedTestimonialMediaUrl('https://utfs.io/f/file-key')).toBe(true);
    expect(isAllowedTestimonialMediaUrl('https://tenant.ufs.sh/f/file-key')).toBe(true);
    expect(isAllowedTestimonialMediaUrl('https://cdn.uploadthing.com/file-key')).toBe(
      true,
    );

    for (const url of [
      'http://utfs.io/f/file-key',
      'https://utfs.io.evil.example/f/file-key',
      'https://evil.example/f/file-key',
      'data:video/mp4;base64,AAAA',
      'blob:https://example.com/file-key',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(isAllowedTestimonialMediaUrl(url)).toBe(false);
    }
  });
});
