/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { AppError, mapDatabaseError } from '@/lib/errors';
import { BoothRetiredError, BOOTH_RETIRED_ERROR_MESSAGE } from '@/lib/services/sponsorship';
import { DemoModeMutationError } from '@/lib/demo-mode-guard';
import { SERIALIZABLE_CONFLICT } from '@/lib/prisma-retry';

export interface SponsorshipActionResult {
  success: boolean;
  error?: string;
  code?: string;
  status?: number;
}

/** Keep transaction exhaustion distinct from preflight and post-commit database failures. */
export function sponsorshipActionFailure(error: unknown): SponsorshipActionResult {
  if (error instanceof AppError && error.exposeMessage && error.code === 'ERR_API_006') return { success: false, ...SERIALIZABLE_CONFLICT };
  const database = error instanceof Prisma.PrismaClientKnownRequestError ? mapDatabaseError(error) : null;
  if (database) return { success: false, error: database.message, code: database.code };
  // Only explicitly public, typed validation/auth failures may supply client copy.
  if (error instanceof AppError && error.exposeMessage &&
      (error.code === 'ERR_API_001' || error.code === 'ERR_AUTH_001' || error.code === 'ERR_AUTH_002')) {
    return { success: false, error: error.message };
  }
  if (error instanceof DemoModeMutationError) return { success: false, error: error.message };
  // Preserve the service's legacy typed contract; never forward its caught message.
  if (error instanceof BoothRetiredError) return { success: false, error: BOOTH_RETIRED_ERROR_MESSAGE };
  return { success: false, error: 'Something went wrong' };
}
