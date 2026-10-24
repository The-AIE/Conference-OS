/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// Recordings-sync helper. Callers in ../index.ts own deployment configuration.
export class ContentSyncError extends Error {
  constructor(code: string, details?: Record<string, string | number | boolean | null>);
  code: string;
  details: Record<string, string | number | boolean | null>;
}
export function describeError(err: unknown): { code: string; details: Record<string, string | number | boolean | null> };
export function formatDetails(details: Record<string, string | number | boolean | null>): string;
