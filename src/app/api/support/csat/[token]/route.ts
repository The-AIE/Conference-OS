/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from 'next/server';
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

function thanksHtml(already: boolean): string {
  const msg = already
    ? 'Thanks — we already recorded your rating.'
    : 'Thanks for your feedback!';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Thanks</title>
<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:1.5rem}main{max-width:28rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .75rem}p{color:#94a3b8;margin:0}</style></head>
<body><main><h1>${msg}</h1><p>You can close this window.</p></main></body></html>`;
}

/**
 * One-tap CSAT: GET /api/support/csat/:token?score=1|2|3
 * Rate-limited public endpoint; single-use token.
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
  const scoreRaw = url.searchParams.get('score');
  const scoreNum = scoreRaw ? Number(scoreRaw) : NaN;
  if (!isCsatScore(scoreNum)) {
    return NextResponse.redirect(
      new URL(`/support/csat/${encodeURIComponent(token)}`, url.origin),
    );
  }

  const result = await recordCsatResponse({
    token,
    score: scoreNum as CsatScore,
  });
  if (!result.ok) {
    return new NextResponse(
      `<!DOCTYPE html><html lang="en"><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;padding:2rem"><h1>Link invalid or expired</h1><p>This rating link is no longer valid.</p></body></html>`,
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }

  return new NextResponse(thanksHtml(Boolean(result.alreadyResponded)), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * Optional comment form POST { score, comment }.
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
    score: body.score,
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
