/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for organizer event image uploads (#1099):
 * banner / logo / hero via UploadThing.
 *
 * Security notes (mirrors #972 Production Hub attachment discipline):
 * - Exact MIME allowlist only (no `image/*`, no SVG — XSS vector).
 * - Per-kind byte caps enforced before presign and again in onUploadComplete.
 * - URL provenance is checked with {@link isAllowedUploadThingUrl}.
 */

import { isAllowedUploadThingUrl } from '@/lib/project-collab-core';

export { isAllowedUploadThingUrl };

export const EVENT_IMAGE_KINDS = ['banner', 'logo', 'hero'] as const;
export type EventImageKind = (typeof EVENT_IMAGE_KINDS)[number];

export const EVENT_IMAGE_BANNER_HERO_MAX_BYTES = 8 * 1024 * 1024; // 8MB
export const EVENT_IMAGE_LOGO_MAX_BYTES = 4 * 1024 * 1024; // 4MB

/**
 * Allowed EXACT MIME types for event images. SVG is intentionally excluded
 * (inline `<svg><script>` is an active-content XSS vector when rendered as
 * an "image"). There is no standard `image/jpg` MIME — browsers report
 * `.jpg`/`.jpeg` as `image/jpeg`.
 */
export const EVENT_IMAGE_ALLOWED_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
] as const satisfies readonly string[];

const EVENT_IMAGE_ALLOWED_CONTENT_TYPE_SET: ReadonlySet<string> = new Set(
  EVENT_IMAGE_ALLOWED_CONTENT_TYPES
);

/**
 * Exact UploadThing route declaration — every key is an exact MIME type so
 * UploadThing refuses disallowed types BEFORE presigning. Max size is 8MB
 * at the route level; logo's 4MB cap is enforced in middleware +
 * onUploadComplete (UploadThing route max is not kind-aware).
 */
export const EVENT_IMAGE_UPLOADTHING_ROUTES = {
  'image/png': { maxFileSize: '8MB' as const, maxFileCount: 1 },
  'image/jpeg': { maxFileSize: '8MB' as const, maxFileCount: 1 },
  'image/webp': { maxFileSize: '8MB' as const, maxFileCount: 1 },
} as const;

export function isEventImageKind(value: string): value is EventImageKind {
  return (EVENT_IMAGE_KINDS as readonly string[]).includes(value);
}

export function isAllowedEventImageContentType(contentType: string): boolean {
  const ct = contentType.trim().toLowerCase();
  if (!ct) return false;
  return EVENT_IMAGE_ALLOWED_CONTENT_TYPE_SET.has(ct);
}

export function maxBytesForEventImageKind(kind: EventImageKind): number {
  return kind === 'logo'
    ? EVENT_IMAGE_LOGO_MAX_BYTES
    : EVENT_IMAGE_BANNER_HERO_MAX_BYTES;
}

export function isAllowedEventImageSize(
  kind: EventImageKind,
  sizeBytes: number
): boolean {
  return (
    Number.isFinite(sizeBytes) &&
    sizeBytes > 0 &&
    sizeBytes <= maxBytesForEventImageKind(kind)
  );
}

export type EventImageCandidateFile = {
  name: string;
  size: number;
  type: string;
};

/**
 * Validate client-declared upload candidates BEFORE presigning (defense in
 * depth on top of the exact route declaration — `type` is client-supplied).
 */
export function validateEventImageUploadCandidate(
  files: readonly EventImageCandidateFile[],
  kind: EventImageKind
): { ok: true } | { ok: false; error: string } {
  if (files.length === 0) {
    return { ok: false, error: 'No files to upload' };
  }
  if (files.length > 1) {
    return { ok: false, error: 'Only one image may be uploaded at a time' };
  }
  const maxBytes = maxBytesForEventImageKind(kind);
  for (const file of files) {
    if (!isAllowedEventImageContentType(file.type || '')) {
      return {
        ok: false,
        error: `File type not allowed: ${file.type || 'unknown'}`,
      };
    }
    if (!isAllowedEventImageSize(kind, file.size)) {
      return {
        ok: false,
        error: `File must be between 1 byte and ${maxBytes} bytes`,
      };
    }
  }
  return { ok: true };
}
