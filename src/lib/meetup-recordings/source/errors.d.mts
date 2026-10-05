/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
