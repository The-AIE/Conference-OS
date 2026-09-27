/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
// Vendored verbatim from mrhinkle/allthingsai-org tools/content-sync/errors.d.mts @ fb3a3f0.
// Keep in lockstep with that file; conference-os-specific code lives in ../index.ts.
export class ContentSyncError extends Error {
  constructor(code: string, details?: Record<string, string | number | boolean | null>);
  code: string;
  details: Record<string, string | number | boolean | null>;
}
export function describeError(err: unknown): { code: string; details: Record<string, string | number | boolean | null> };
export function formatDetails(details: Record<string, string | number | boolean | null>): string;
