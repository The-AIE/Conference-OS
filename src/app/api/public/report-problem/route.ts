/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';
import {
  normalizeCreateBugReportInput,
  type CreateBugReportInput,
} from '@/lib/bug-reports';
import { prisma } from '@/lib/db';
import { errorResponse } from '@/lib/errors';
import { InputSecurityError, stripControlChars } from '@/lib/input-security';
import { createLogger } from '@/lib/logger';
import { ModerationError } from '@/lib/moderation';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { requiredTrimmedString } from '@/lib/schemas';

const reportProblemBodySchema = z
  .object({
    description: requiredTrimmedString,
    path: z.unknown().optional(),
    errorCode: z.unknown().optional(),
    source: z.unknown().optional(),
    eventSlug: z.unknown().optional(),
  })
  .passthrough();

const log = createLogger('report-problem');
const MAX_PATH_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_USER_AGENT_LENGTH = 300;

// Same character class src/lib/moderation.ts strips before matching
// (zero-width / bidi-override / soft-hyphen, commonly used to smuggle
// blocked words past a filter or spoof displayed text direction). Applied
// here to path/userAgent too — round 1 of the #984 fix-forward review
// correctly caught that stripControlChars alone does NOT remove these
// (they're not C0/C1 controls), even though an earlier version of this
// file's comments claimed it did.
const BIDI_AND_ZERO_WIDTH_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/g;

function stripBidiAndZeroWidth(value: string): string {
  return value.replace(BIDI_AND_ZERO_WIDTH_RE, '');
}

function normalizePath(raw: string): string {
  let p = (raw || '/').split(/[?#]/, 1)[0] || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return stripBidiAndZeroWidth(p).slice(0, MAX_PATH_LENGTH);
}

/**
 * Bearer-token-bearing route prefixes reachable by the root `AppErrorBoundary`
 * (`src/app/layout.tsx`) — a single-use magic-link/claim/invite token lives in
 * the path itself, not a header or cookie, on each of these. Retroactive
 * cross-vendor review of #982 (Codex, post-merge) found the original
 * implementation stored `window.location.pathname` verbatim: an anonymous
 * visitor reporting an error from, say, a transfer-claim page would copy a
 * live single-use credential into `BugReport`, server logs, and any mirrored
 * GitHub issue. Redact the token segment before it ever leaves the client's
 * captured path. This is an explicit allowlist of known token routes (not a
 * generic high-entropy-string heuristic) — deliberately, so it never
 * false-positives on a legitimate slug; the tradeoff is that a *new*
 * token-bearing route added later needs a matching entry here too (tracked
 * as a residual limitation, not silently assumed complete).
 */
const SENSITIVE_PATH_PATTERNS: RegExp[] = [
  /^(\/embed\/)[^/]+/,
  /^(\/support\/csat\/)[^/]+/,
  /^(\/reports\/)[^/]+/,
  /^(\/api\/invoices\/)[^/]+/,
  /^(\/api\/support\/csat\/)[^/]+/,
  /^(\/events\/[^/]+\/invite\/)[^/]+/,
  /^(\/events\/[^/]+\/reviewer-invite\/)[^/]+/,
  /^(\/events\/[^/]+\/sponsor-claim\/)[^/]+/,
  /^(\/events\/[^/]+\/connect\/)[^/]+/,
  /^(\/events\/[^/]+\/register\/transfer\/)[^/]+/,
  /^(\/events\/[^/]+\/register\/group\/claim\/)[^/]+/,
];

/** Replace a matched token-route's token segment with a fixed placeholder. */
function redactSensitivePathSegments(path: string): string {
  for (const pattern of SENSITIVE_PATH_PATTERNS) {
    const match = pattern.exec(path);
    if (match) {
      const prefix = match[1];
      const rest = path.slice(match[0].length);
      return `${prefix}[redacted]${rest}`;
    }
  }
  return path;
}

/**
 * POST /api/public/report-problem
 *
 * Anonymous-safe "Report a problem" path (#46a): the in-app bug reporter
 * (#291, `BugReport` model + /organizer/bug-reports triage) is deliberately
 * gated to demo-session or signed-in callers (a `'use server'` action has
 * no per-IP rate limit of its own). This route is the rate-limited public
 * counterpart for a genuinely anonymous visitor — e.g. someone hitting a
 * broken registration flow before signing in — writing into the SAME
 * `BugReport` table so it shows up in the existing triage view with no new
 * schema and no second parallel reporting system.
 */
export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    const rl = await checkRateLimitPreset(
      'public:report-problem',
      ip,
      'publicForm'
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const body = await parseBody(reportProblemBodySchema, request, {
      message: 'description is required',
    });
    if (body instanceof Response) return body;

    const rawDescription = body.description;

    const path = redactSensitivePathSegments(
      normalizePath(typeof body.path === 'string' ? body.path : '/')
    );
    // pageContext bypasses normalizeCreateBugReportInput's assertClean
    // entirely (that pipeline only moderates title/description) — strip
    // control chars AND the zero-width/bidi-override class here so an
    // anonymous caller can't smuggle an invisible-formatting or
    // direction-spoofing sequence into pageContext.userAgent, which later
    // gets interpolated verbatim into an optional GitHub issue Markdown
    // body (src/lib/bug-reports.ts). This is NOT full profanity/prompt-
    // injection moderation (deliberately — userAgent is metadata, not
    // user-authored prose, and running assertClean on it risks a false-
    // positive 400 over a caller's own unremarkable browser string).
    const userAgent = stripBidiAndZeroWidth(
      stripControlChars(request.headers.get('user-agent') || '')
    ).slice(0, MAX_USER_AGENT_LENGTH);
    const errorCode = typeof body.errorCode === 'string' ? body.errorCode : null;
    const source = typeof body.source === 'string' ? body.source : null;
    const eventSlug = typeof body.eventSlug === 'string' ? body.eventSlug : null;

    // Fold structured context into the description text rather than
    // extending bug-reports.ts's pageContext key whitelist for a narrow
    // caller — keeps the shared normalization/moderation module untouched.
    const contextLine = [
      errorCode ? `code: ${errorCode}` : null,
      source ? `source: ${source}` : null,
      eventSlug ? `event: ${eventSlug}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const description = (
      contextLine
        ? `[${contextLine}]\n\n${rawDescription}`
        : rawDescription
    ).slice(0, MAX_DESCRIPTION_LENGTH);

    // bug-reports.ts's title bound (TITLE_MAX = 200) throws rather than
    // truncates, and MAX_PATH_LENGTH (300) + the "Reported problem on "
    // prefix can exceed it — clamp the path portion so a long route never
    // turns a legitimate report into a confusing 400 about a "Title" field
    // the caller never saw.
    const titlePath = path.length > 150 ? `${path.slice(0, 150)}…` : path;
    const input: CreateBugReportInput = {
      title: `Reported problem on ${titlePath}`,
      description,
      pageUrl: path,
      pageContext: {
        pathname: path,
        userAgent: userAgent || undefined,
        capturedAt: new Date().toISOString(),
      },
    };

    let normalized;
    try {
      normalized = normalizeCreateBugReportInput(input);
    } catch (err) {
      if (err instanceof InputSecurityError || err instanceof ModerationError) {
        return errorResponse('ERR_API_001', { message: err.message });
      }
      throw err;
    }

    const created = await prisma.bugReport.create({
      data: {
        title: normalized.title,
        description: normalized.description,
        pageUrl: normalized.pageUrl,
        pageContext:
          normalized.pageContext === null
            ? Prisma.JsonNull
            : (normalized.pageContext as Prisma.InputJsonValue),
        screenshotUrl: normalized.screenshotUrl,
        reporterName: normalized.reporterName,
        reporterEmail: normalized.reporterEmail,
        reporterClerkId: null,
        eventId: null,
        status: normalized.status,
      },
      select: { id: true },
    });

    log.info('anonymous problem report recorded', { id: created.id, path });
    return NextResponse.json({ ok: true, id: created.id }, { status: 201 });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    log.error('failed to record problem report', {
      error: err instanceof Error ? err.message : String(err),
    });
    // Never fail the caller's own error-recovery flow because reporting broke.
    return new NextResponse(null, { status: 204 });
  }
}
