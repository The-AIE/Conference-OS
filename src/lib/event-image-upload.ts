/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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

const EVENT_IMAGE_KINDS = ['banner', 'logo', 'hero'] as const;
export type EventImageKind = (typeof EVENT_IMAGE_KINDS)[number];

export const EVENT_IMAGE_BANNER_HERO_MAX_BYTES = 8 * 1024 * 1024; // 8MB
export const EVENT_IMAGE_LOGO_MAX_BYTES = 4 * 1024 * 1024; // 4MB

/**
 * Allowed EXACT MIME types for event images. SVG is intentionally excluded
 * (inline `<svg><script>` is an active-content XSS vector when rendered as
 * an "image"). There is no standard `image/jpg` MIME — browsers report
 * `.jpg`/`.jpeg` as `image/jpeg`.
 */
const EVENT_IMAGE_ALLOWED_CONTENT_TYPES = [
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
 * Fields `upload_event_image` may set (#2278). Distinct from
 * {@link EventImageKind}, which is the organizer presign route's
 * banner|logo|hero set. hero / heroPoster / banner / sizzlePoster share
 * the 8MB cap; logo stays at 4MB.
 *
 * Organization homepage images are not in this set.
 */
export const EVENT_IMAGE_FIELD_KINDS = [
  'hero',
  'heroPoster',
  'logo',
  'banner',
  'sizzlePoster',
] as const;

export type EventImageFieldKind = (typeof EVENT_IMAGE_FIELD_KINDS)[number];

export type AllowedEventImageContentType = 'image/png' | 'image/jpeg' | 'image/webp';

/**
 * Decoded-byte cap for an image inlined as `dataBase64` on the MCP tool.
 * Vercel serverless request bodies top out near 4.5MB. Base64 expands by
 * about 4/3, so an 8MB file (~11MB of JSON) cannot arrive. Callers use
 * `sourceUrl` for anything larger, up to {@link maxBytesForEventImageField}.
 */
export const EVENT_IMAGE_INLINE_BASE64_MAX_BYTES = 3 * 1024 * 1024;

export function isEventImageFieldKind(value: string): value is EventImageFieldKind {
  return (EVENT_IMAGE_FIELD_KINDS as readonly string[]).includes(value);
}

export function maxBytesForEventImageField(kind: EventImageFieldKind): number {
  return kind === 'logo'
    ? EVENT_IMAGE_LOGO_MAX_BYTES
    : EVENT_IMAGE_BANNER_HERO_MAX_BYTES;
}

/**
 * Sniff a PNG, JPEG, or WebP signature. Anything else — SVG, GIF, PDF,
 * or unsniffable bytes — returns null. Declared Content-Type is ignored
 * here; {@link validateEventImageBytes} is what rejects a mismatch.
 */
export function sniffAllowedEventImageType(
  bytes: Uint8Array
): AllowedEventImageContentType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function declaredImageType(value: string | null | undefined): string | null {
  if (value == null) return null;
  const ct = value.split(';')[0]?.trim().toLowerCase() ?? '';
  return ct.length > 0 ? ct : null;
}

export type EventImageBytesResult =
  | { ok: true; contentType: AllowedEventImageContentType }
  | { ok: false; error: string };

/**
 * Validate actual image bytes for one event image field.
 * The declared type is not trusted: magic bytes must be png, jpeg, or
 * webp, and a non-empty declared type that disagrees is rejected.
 * An empty declared type is allowed and the sniffed type is used.
 */
export function validateEventImageBytes(args: {
  kind: EventImageFieldKind;
  bytes: Uint8Array;
  declaredContentType?: string | null;
}): EventImageBytesResult {
  if (!args.bytes || args.bytes.byteLength <= 0) {
    return { ok: false, error: 'Image is empty' };
  }
  const cap = maxBytesForEventImageField(args.kind);
  if (args.bytes.byteLength > cap) {
    return {
      ok: false,
      error: `Image is ${args.bytes.byteLength} bytes, which exceeds the ${cap} byte cap for ${args.kind}`,
    };
  }
  const sniffed = sniffAllowedEventImageType(args.bytes);
  if (!sniffed) {
    return {
      ok: false,
      error:
        'Image bytes are not a PNG, JPEG, or WebP file. SVG and other types are rejected.',
    };
  }
  const declared = declaredImageType(args.declaredContentType);
  if (declared && declared !== sniffed) {
    return {
      ok: false,
      error: `Declared content type ${declared} does not match the file signature ${sniffed}`,
    };
  }
  return { ok: true, contentType: sniffed };
}

export function eventImageInlineTooLargeMessage(decodedBytes: number): string {
  return (
    `dataBase64 decodes to ${decodedBytes} bytes, which exceeds the ` +
    `${EVENT_IMAGE_INLINE_BASE64_MAX_BYTES} byte (3MB) inline cap. ` +
    'Vercel serverless request bodies are about 4.5MB, so an 8MB image cannot be sent as base64. ' +
    'Use sourceUrl for larger files (up to 8MB for hero, heroPoster, banner, and sizzlePoster; 4MB for logo).'
  );
}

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
