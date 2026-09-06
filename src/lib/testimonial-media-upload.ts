/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure validation for testimonial video and caption uploads (#1854 Packet A).
 *
 * UploadThing's route declaration is an early provider-side boundary, but its
 * callback fields are still untrusted input. Keep the MIME and byte rules in
 * one server-safe helper so middleware validates before presign and the
 * completion callback applies the same policy before returning a hosted URL.
 */

import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';

export const TESTIMONIAL_MEDIA_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB

const TESTIMONIAL_MEDIA_CONTENT_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'text/vtt',
] as const satisfies readonly string[];

const TESTIMONIAL_MEDIA_CONTENT_TYPE_SET: ReadonlySet<string> = new Set(
  TESTIMONIAL_MEDIA_CONTENT_TYPES,
);

/** Exact MIME routes only: no `video`, `text`, `blob`, or wildcard key. */
export const TESTIMONIAL_MEDIA_UPLOADTHING_ROUTES = {
  'video/mp4': { maxFileSize: '32MB' as const, maxFileCount: 1 },
  'video/webm': { maxFileSize: '32MB' as const, maxFileCount: 1 },
  'video/quicktime': { maxFileSize: '32MB' as const, maxFileCount: 1 },
  'text/vtt': { maxFileSize: '32MB' as const, maxFileCount: 1 },
} as const;

export type TestimonialMediaCandidateFile = {
  name: string;
  size: number;
  type: string;
};

export function isAllowedTestimonialMediaContentType(
  contentType: string,
): boolean {
  const normalized = contentType.trim().toLowerCase();
  return (
    normalized.length > 0 &&
    TESTIMONIAL_MEDIA_CONTENT_TYPE_SET.has(normalized)
  );
}

export function isAllowedTestimonialMediaSize(sizeBytes: number): boolean {
  return (
    Number.isFinite(sizeBytes) &&
    sizeBytes > 0 &&
    sizeBytes <= TESTIMONIAL_MEDIA_MAX_BYTES
  );
}

export function isAllowedTestimonialMediaUrl(url: string): boolean {
  return isAllowedUploadThingUrl(url);
}

export function validateTestimonialMediaUploadCandidate(
  files: readonly TestimonialMediaCandidateFile[],
): { ok: true } | { ok: false; error: string } {
  if (files.length === 0) {
    return { ok: false, error: 'No files to upload' };
  }
  if (files.length > 1) {
    return {
      ok: false,
      error: 'Only one testimonial media file may be uploaded at a time',
    };
  }

  const [file] = files;
  if (!file || !isAllowedTestimonialMediaContentType(file.type || '')) {
    return {
      ok: false,
      error: 'File type not allowed. Upload an MP4, WebM, MOV, or WebVTT file.',
    };
  }
  if (!isAllowedTestimonialMediaSize(file.size)) {
    return {
      ok: false,
      error: `File must be between 1 byte and ${TESTIMONIAL_MEDIA_MAX_BYTES} bytes`,
    };
  }

  return { ok: true };
}
