/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';
import { AppError, isErrorCode } from '@/lib/errors';

/** Diagnostic classification only: never serialize a caught object or its nested data. */
export function boundedErrorFields(error: unknown): { name: string; code: string } {
  if (error instanceof AppError && isErrorCode(error.code)) return { name: 'AppError', code: error.code };
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const code = ['P1001', 'P1002', 'P2002', 'P2003', 'P2025', 'P2034'].includes(error.code) ? error.code : 'UNKNOWN';
    return { name: 'PrismaClientKnownRequestError', code };
  }
  return { name: error instanceof Error ? 'Error' : 'Unknown', code: 'UNKNOWN' };
}
