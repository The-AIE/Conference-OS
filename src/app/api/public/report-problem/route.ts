/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';
import {
  normalizeCreateBugReportInput,
  type CreateBugReportInput,
} from '@/lib/bug-reports';
import { InputSecurityError } from '@/lib/input-security';
import { ModerationError } from '@/lib/moderation';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';

const log = createLogger('report-problem');
const MAX_PATH_LENGTH = 300;
const MAX_DESCRIPTION_LENGTH = 2000;

function normalizePath(raw: string): string {
  let p = (raw || '/').split(/[?#]/, 1)[0] || '/';
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/+/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p.slice(0, MAX_PATH_LENGTH);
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

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'invalid request body' },
        { status: 400 }
      );
    }

    const rawDescription =
      typeof body.description === 'string' ? body.description.trim() : '';
    if (!rawDescription) {
      return NextResponse.json(
        { error: 'description is required' },
        { status: 400 }
      );
    }

    const path = normalizePath(typeof body.path === 'string' ? body.path : '/');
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
        userAgent: request.headers.get('user-agent') || undefined,
        capturedAt: new Date().toISOString(),
      },
    };

    let normalized;
    try {
      normalized = normalizeCreateBugReportInput(input);
    } catch (err) {
      if (err instanceof InputSecurityError || err instanceof ModerationError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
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
    log.error('failed to record problem report', {
      error: err instanceof Error ? err.message : String(err),
    });
    // Never fail the caller's own error-recovery flow because reporting broke.
    return new NextResponse(null, { status: 204 });
  }
}
