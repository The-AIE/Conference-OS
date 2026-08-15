/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared hosted-image field helpers (#1220).
 *
 * Upload itself goes through the existing UploadThing `eventImage` route
 * (png/jpeg/webp, SVG excluded, logo cap 4MB). These helpers only guard
 * the *paste* path so a data: URI cannot land in the controlled URL field
 * — the #1209 bug class.
 */

import {
  EVENT_IMAGE_LOGO_MAX_BYTES,
  type EventImageKind,
  maxBytesForEventImageKind,
} from '@/lib/event-image-upload';

export {
  EVENT_IMAGE_LOGO_MAX_BYTES,
  EVENT_IMAGE_BANNER_HERO_MAX_BYTES,
  maxBytesForEventImageKind,
} from '@/lib/event-image-upload';
export type { EventImageKind } from '@/lib/event-image-upload';

export const HOSTED_IMAGE_DATA_URI_REJECTION =
  'Image URL cannot be a data: URI. Upload a PNG, JPG, or WebP, or paste an HTTPS URL.';

export const HOSTED_IMAGE_SCRIPT_URI_REJECTION =
  'Image URL must be an HTTPS address, not a script URL.';

const DATA_URI_RE = /^\s*data:/i;
const JAVASCRIPT_URI_RE = /^\s*javascript:/i;

export function isDataUri(value: string): boolean {
  return DATA_URI_RE.test(value);
}

export function isScriptUri(value: string): boolean {
  return JAVASCRIPT_URI_RE.test(value);
}

/**
 * Returns a user-facing rejection for a pasted/typed image URL, or null
 * when the value is empty or not a known-bad scheme. HTTPS shape is
 * re-checked on save by {@link normalizeOptionalHttpUrl}.
 */
export function hostedImageUrlRejection(value: string): string | null {
  if (!value.trim()) return null;
  if (isDataUri(value)) return HOSTED_IMAGE_DATA_URI_REJECTION;
  if (isScriptUri(value)) return HOSTED_IMAGE_SCRIPT_URI_REJECTION;
  return null;
}

export type HostedImageUrlApplyResult =
  | { value: string; rejected: false }
  | { value: string; rejected: true; error: string };

/**
 * Apply a new URL-field value. Rejected schemes keep `current` so a failed
 * paste cannot wipe a previously saved hosted URL.
 */
export function applyHostedImageUrlInput(
  current: string,
  next: string
): HostedImageUrlApplyResult {
  const error = hostedImageUrlRejection(next);
  if (error) {
    return { value: current, rejected: true, error };
  }
  return { value: next, rejected: false };
}

export function hostedImageMaxBytes(kind: EventImageKind = 'logo'): number {
  return maxBytesForEventImageKind(kind);
}

export function hostedImageMaxMegabytes(kind: EventImageKind = 'logo'): number {
  return hostedImageMaxBytes(kind) / (1024 * 1024);
}

export function hostedImageHint(kind: EventImageKind = 'logo'): string {
  const mb = hostedImageMaxMegabytes(kind);
  return `Upload a PNG, JPG, or WebP (max ${mb}MB), or paste an HTTPS image URL. SVG is not accepted.`;
}

export const HOSTED_IMAGE_LOGO_MAX_BYTES = EVENT_IMAGE_LOGO_MAX_BYTES;
