/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for organization sizzle-reel uploads (#1212).
 *
 * Poster reuses the existing `organizationImage` UploadThing route
 * (PNG/JPEG/WebP, 4MB — same as logo/favicon). Video is a sibling route
 * with exact MIME types and a 32MB cap so a realistic 1080p reel
 * (the seeded asset is ~12MB) can be hosted. Both paths return a hosted
 * HTTPS URL; data URIs are never accepted.
 *
 * Security notes (same discipline as #1099 / #1114):
 * - Exact MIME allowlist only (no `video/*`, no `image/*`, no SVG).
 * - Byte caps enforced before presign and again in onUploadComplete.
 * - URL provenance is checked with {@link isAllowedUploadThingUrl}.
 */

import {
  EVENT_IMAGE_LOGO_MAX_BYTES,
  isAllowedEventImageContentType,
  validateEventImageUploadCandidate,
  type EventImageCandidateFile,
} from '@/lib/event-image-upload';
import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';

export { isAllowedUploadThingUrl, isAllowedEventImageContentType };

const ORGANIZATION_SIZZLE_KINDS = ['poster', 'video'] as const;
export type OrganizationSizzleKind = (typeof ORGANIZATION_SIZZLE_KINDS)[number];

export const ORGANIZATION_SIZZLE_POSTER_MAX_BYTES = EVENT_IMAGE_LOGO_MAX_BYTES;
export const ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES = 32 * 1024 * 1024; // 32MB

/**
 * Allowed EXACT MIME types for the sizzle reel. Browsers report `.mp4` as
 * `video/mp4`, `.webm` as `video/webm`, and `.mov` as `video/quicktime`.
 * There is no broad `video/*` — UploadThing would otherwise presign types
 * we do not intend to host.
 */
const SIZZLE_VIDEO_ALLOWED_CONTENT_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
] as const satisfies readonly string[];

const SIZZLE_VIDEO_ALLOWED_CONTENT_TYPE_SET: ReadonlySet<string> = new Set(
  SIZZLE_VIDEO_ALLOWED_CONTENT_TYPES
);

/**
 * Exact UploadThing route declaration for the sizzle reel. Every key is an
 * exact MIME type so UploadThing refuses disallowed types BEFORE presigning.
 */
export const ORGANIZATION_SIZZLE_VIDEO_UPLOADTHING_ROUTES = {
  'video/mp4': { maxFileSize: '32MB' as const, maxFileCount: 1 },
  'video/webm': { maxFileSize: '32MB' as const, maxFileCount: 1 },
  'video/quicktime': { maxFileSize: '32MB' as const, maxFileCount: 1 },
} as const;

export function isOrganizationSizzleKind(
  value: string
): value is OrganizationSizzleKind {
  return (ORGANIZATION_SIZZLE_KINDS as readonly string[]).includes(value);
}

export function isAllowedSizzleVideoContentType(contentType: string): boolean {
  const ct = contentType.trim().toLowerCase();
  if (!ct) return false;
  return SIZZLE_VIDEO_ALLOWED_CONTENT_TYPE_SET.has(ct);
}

export function isAllowedSizzleVideoSize(sizeBytes: number): boolean {
  return (
    Number.isFinite(sizeBytes) &&
    sizeBytes > 0 &&
    sizeBytes <= ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES
  );
}

export type OrganizationMediaCandidateFile = EventImageCandidateFile;

/**
 * Validate client-declared upload candidates BEFORE presigning.
 * Poster delegates to the existing logo-sized image validator so the
 * allowlist cannot drift from `organizationImage`.
 */
export function validateOrganizationMediaUploadCandidate(
  files: readonly OrganizationMediaCandidateFile[],
  kind: OrganizationSizzleKind
): { ok: true } | { ok: false; error: string } {
  if (kind === 'poster') {
    return validateEventImageUploadCandidate(files, 'logo');
  }
  if (files.length === 0) {
    return { ok: false, error: 'No files to upload' };
  }
  if (files.length > 1) {
    return { ok: false, error: 'Only one video may be uploaded at a time' };
  }
  for (const file of files) {
    if (!isAllowedSizzleVideoContentType(file.type || '')) {
      return {
        ok: false,
        error: `File type not allowed: ${file.type || 'unknown'}. Upload an MP4, WebM, or MOV.`,
      };
    }
    if (!isAllowedSizzleVideoSize(file.size)) {
      return {
        ok: false,
        error: `File must be between 1 byte and ${ORGANIZATION_SIZZLE_VIDEO_MAX_BYTES} bytes`,
      };
    }
  }
  return { ok: true };
}

/**
 * True when a value is an inlined data URI or other base64 payload that
 * must never be written into Organization.sizzleVideoUrl / sizzlePosterUrl.
 */
export function isInlinedMediaPayload(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^data:/i.test(trimmed)) return true;
  return /;base64,/i.test(trimmed);
}
