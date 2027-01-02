/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { isNextControlFlowError } from '@/lib/api-validation';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import { isMailCaptureReadable, listCapturedMail } from '@/lib/mail-capture';

/**
 * Preview smoke and local tests read the in-memory non-production mail sink.
 * Production without MAIL_CAPTURE_MODE=capture hides the route. The handler
 * re-checks CRON_SECRET before returning any captured recipient or body.
 */
export const dynamic = 'force-dynamic';

function verifyCronSecret(
  provided: string | null,
  expected: string | undefined
): boolean {
  if (!provided || !expected) return false;
  const prefix = 'Bearer ';
  const token = provided.startsWith(prefix) ? provided.slice(prefix.length) : provided;
  if (token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

export async function GET(request: Request) {
  try {
    if (!isMailCaptureReadable()) {
      return errorResponse('ERR_API_002');
    }
    if (!verifyCronSecret(request.headers.get('authorization'), process.env.CRON_SECRET)) {
      return errorResponse('ERR_AUTH_001');
    }
    return NextResponse.json(
      { captures: listCapturedMail() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
