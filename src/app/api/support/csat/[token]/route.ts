/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from 'next/server';
import { assertNotBot } from '@/lib/bot-protection';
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
  const { token } = await context.params;
  const ip = clientIpFromRequest(request);
  const rl = await checkRateLimitPreset('public:support-csat', ip, 'publicSensitive');
  if (!rl.allowed) {
    return rateLimitResponse(rl, 'Too many rating attempts. Try again later.');
  }

  const url = new URL(request.url);
  const formUrl = new URL(
    `/support/csat/${encodeURIComponent(token)}`,
    url.origin,
  );
  const scoreRaw = url.searchParams.get('score');
  const scoreNum = scoreRaw ? Number(scoreRaw) : NaN;
  if (isCsatScore(scoreNum)) {
    formUrl.searchParams.set('score', String(scoreNum));
  }

  return NextResponse.redirect(formUrl, {
    headers: { 'Cache-Control': 'no-store' },
  });
}

/**
 * Submit CSAT rating: POST { score, comment }.
 * Sole path that may consume the token and record a score.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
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
    return NextResponse.json({ error: bot.error }, { status: 403 });
  }

  let body: { score?: unknown; comment?: unknown } = {};
  try {
    body = (await request.json()) as { score?: unknown; comment?: unknown };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  if (!isCsatScore(body.score)) {
    return NextResponse.json({ error: 'Invalid score' }, { status: 400 });
  }

  const result = await recordCsatResponse({
    token,
    score: body.score as CsatScore,
    comment: typeof body.comment === 'string' ? body.comment : null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: 404 });
  }
  return NextResponse.json({
    ok: true,
    alreadyResponded: Boolean(result.alreadyResponded),
  });
}
