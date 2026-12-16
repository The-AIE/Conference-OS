/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { mapDatabaseError } from '@/lib/errors';
import { SerializableConflictError, SERIALIZABLE_CONFLICT } from '@/lib/prisma-retry';

export interface SponsorshipActionResult {
  success: boolean;
  error?: string;
  code?: string;
  status?: number;
}

/** Keep transaction exhaustion distinct from preflight and post-commit database failures. */
export function sponsorshipActionFailure(error: unknown): SponsorshipActionResult {
  if (error instanceof SerializableConflictError) return { success: false, ...SERIALIZABLE_CONFLICT };
  const database = mapDatabaseError(error);
  if (database) return { success: false, error: database.message, code: database.code };
  // Preserve existing service validation and authorization messages.
  return { success: false, error: error instanceof Error ? error.message : 'Something went wrong' };
}
