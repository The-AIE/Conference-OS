/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for in-widget bug-report screenshot uploads (#1191).
 *
 * Security notes (mirrors #1099 event-image and #972 task-attachment discipline):
 * - Exact MIME allowlist only (no `image/*`, no SVG — XSS vector).
 * - Size cap enforced before presign and again in onUploadComplete.
 * - URL provenance is checked with {@link isAllowedUploadThingUrl}.
 * - Content types are a subset of the shared attachment allowlist so we never
 *   accept a type that {@link isAllowedAttachmentContentType} rejects.
 */

import {
  isAllowedAttachmentContentType,
  isAllowedUploadThingUrl,
  validateUploadCandidateFiles,
} from '@/lib/project-collab-core';

export { isAllowedUploadThingUrl };

/** 8MB — consistent with other image routes (event banner/hero, attachment images). */
export const BUG_REPORT_SCREENSHOT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Allowed EXACT MIME types for bug-report screenshots. SVG is intentionally
 * excluded (inline `<svg><script>` is an XSS vector when rendered as an
 * "image"). GIF is allowed here (unlike event branding images) because a
 * reporter may capture an animated reproduction of a UI bug.
 */
export const BUG_REPORT_SCREENSHOT_ALLOWED_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
] as const satisfies readonly string[];

const BUG_REPORT_SCREENSHOT_ALLOWED_CONTENT_TYPE_SET: ReadonlySet<string> =
  new Set(BUG_REPORT_SCREENSHOT_ALLOWED_CONTENT_TYPES);

/**
 * Exact UploadThing route declaration — every key is an exact MIME type so
 * UploadThing refuses disallowed types BEFORE presigning. Single file only.
 */
export const BUG_REPORT_SCREENSHOT_UPLOADTHING_ROUTES = {
  'image/png': { maxFileSize: '8MB' as const, maxFileCount: 1 },
  'image/jpeg': { maxFileSize: '8MB' as const, maxFileCount: 1 },
  'image/gif': { maxFileSize: '8MB' as const, maxFileCount: 1 },
  'image/webp': { maxFileSize: '8MB' as const, maxFileCount: 1 },
} as const;

export function isAllowedBugReportScreenshotContentType(
  contentType: string
): boolean {
  const ct = contentType.trim().toLowerCase();
  if (!ct) return false;
  // Exact screenshot allowlist AND shared attachment allowlist (defense in
  // depth — never accept a type project-collab rejects).
  return (
    BUG_REPORT_SCREENSHOT_ALLOWED_CONTENT_TYPE_SET.has(ct) &&
    isAllowedAttachmentContentType(ct)
  );
}

export function isAllowedBugReportScreenshotSize(sizeBytes: number): boolean {
  return (
    Number.isFinite(sizeBytes) &&
    sizeBytes > 0 &&
    sizeBytes <= BUG_REPORT_SCREENSHOT_MAX_BYTES
  );
}

export type BugReportScreenshotCandidateFile = {
  name: string;
  size: number;
  type: string;
};

/**
 * Validate client-declared upload candidates BEFORE presigning (defense in
 * depth on top of the exact route declaration — `type` is client-supplied).
 *
 * Reuses {@link validateUploadCandidateFiles} for the shared MIME/size floor,
 * then tightens to images-only, single file, and the 8MB screenshot cap.
 */
export function validateBugReportScreenshotUploadCandidate(
  files: readonly BugReportScreenshotCandidateFile[]
): { ok: true } | { ok: false; error: string } {
  if (files.length === 0) {
    return { ok: false, error: 'No files to upload' };
  }
  if (files.length > 1) {
    return { ok: false, error: 'Only one screenshot may be uploaded at a time' };
  }

  // Shared attachment allowlist + size floor (16MB). Screenshot route is a
  // stricter subset (images only, 8MB) checked below.
  const shared = validateUploadCandidateFiles([...files], 0);
  if (!shared.ok) {
    return shared;
  }

  for (const file of files) {
    if (!isAllowedBugReportScreenshotContentType(file.type || '')) {
      return {
        ok: false,
        error: `File type not allowed: ${file.type || 'unknown'}`,
      };
    }
    if (!isAllowedBugReportScreenshotSize(file.size)) {
      return {
        ok: false,
        error: `File must be between 1 byte and ${BUG_REPORT_SCREENSHOT_MAX_BYTES} bytes`,
      };
    }
  }
  return { ok: true };
}
