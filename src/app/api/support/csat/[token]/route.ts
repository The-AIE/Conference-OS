/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isNextControlFlowError, parseBody, parseQuery } from '@/lib/api-validation';
import { assertNotBot } from '@/lib/bot-protection';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import {
  isCsatScore,
  recordCsatResponse,
  type CsatScore,
} from '@/lib/support/csat';

const csatQuerySchema = z.object({
  score: z.string().optional(),
});

const csatBodySchema = z
  .object({
    score: z.unknown().optional(),
    comment: z.unknown().optional(),
  })
  .passthrough();

export const dynamic = 'force-dynamic';

/**
 * Public CSAT link entry: GET /api/support/csat/:token[?score=1|2|3]
 *
 * Read-only with respect to the CSAT token: scanners/preview bots that GET
 * the link must not consume the single-use token or record a score. Only POST
 * may call recordCsatResponse. Always redirects to the form page (optionally
 * preselecting score via query).
 *
 * Note: the shared rate-limiter may still write a counter row (INSERT … ON
 * CONFLICT UPDATE). That is intentional anti-abuse bookkeeping, not CSAT
 * state mutation.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:support-csat', ip, 'publicSensitive');
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many rating attempts. Try again later.');
    }

    const parsed = parseQuery(csatQuerySchema, request);
    if (parsed instanceof Response) return parsed;
    const url = new URL(request.url);
    const formUrl = new URL(
      `/support/csat/${encodeURIComponent(token)}`,
      url.origin,
    );
    const scoreRaw = parsed.score ?? null;
    const scoreNum = scoreRaw ? Number(scoreRaw) : NaN;
    if (isCsatScore(scoreNum)) {
      formUrl.searchParams.set('score', String(scoreNum));
    }

    return NextResponse.redirect(formUrl, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

/**
 * Submit CSAT rating: POST { score, comment }.
 * Sole path that may consume the token and record a score.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset('public:support-csat', ip, 'publicSensitive');
    if (!rl.allowed) {
      return rateLimitResponse(rl, 'Too many rating attempts. Try again later.');
    }

    // #963 item 4 / #965 finding 3: additive bot classification, checked
    // before any DB write. Only the POST handler is in BOTID_PROTECTED_PATHS
    // (GET is intentionally not — it stays side-effect-free w.r.t. the CSAT
    // token regardless, so there is nothing here for BotID to protect).
    const bot = await assertNotBot();
    if (!bot.ok) {
      return errorResponse('ERR_AUTH_002', { message: bot.error });
    }

    const body = await parseBody(csatBodySchema, request);
    if (body instanceof Response) return body;

    if (!isCsatScore(body.score)) {
      return errorResponse('ERR_API_001', { message: 'Invalid score' });
    }

    const result = await recordCsatResponse({
      token,
      score: body.score as CsatScore,
      comment: typeof body.comment === 'string' ? body.comment : null,
    });
    if (!result.ok) {
      return errorResponse('ERR_API_002', { message: result.reason });
    }
    return NextResponse.json({
      ok: true,
      alreadyResponded: Boolean(result.alreadyResponded),
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
