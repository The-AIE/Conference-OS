/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomInt } from 'node:crypto';
import { hostname } from 'node:os';
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';
import { assertNotBot } from '@/lib/bot-protection';
import {
  normalizeCreateBugReportInput,
  type BugReportPageContext,
} from '@/lib/bug-reports';
import { prisma } from '@/lib/db';
import { errorResponse, errorResponseFromUnknown } from '@/lib/errors';
import {
  DEFAULT_FREE_TEXT_MAX,
  InputSecurityError,
} from '@/lib/input-security';
import { createLogger } from '@/lib/logger';
import { ModerationError } from '@/lib/moderation';
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from '@/lib/rate-limit';
import { HttpUrlValidationError } from '@/lib/url-validation';

const TRIAGE_PATH = '/organizer/bug-reports';

/** Same caps as normalizeCreateBugReportInput (title 200, name 120, email 254). */
const TITLE_MAX = 200;
const DESCRIPTION_MAX = DEFAULT_FREE_TEXT_MAX;
const EMAIL_MAX = 254;
const NAME_MAX = 120;

const publicBugReportBodySchema = z
  .object({
    website: z.unknown().optional(),
    title: z.unknown().optional(),
    description: z.unknown().optional(),
    type: z.unknown().optional(),
    severity: z.unknown().optional(),
    pageUrl: z.unknown().optional(),
    pageContext: z.unknown().optional(),
    reporterName: z.unknown().optional(),
    reporterEmail: z.unknown().optional(),
    screenshotUrl: z.unknown().optional(),
  })
  .passthrough();

const log = createLogger('public-bug-report');

const MISSING_IP_MESSAGE =
  "We couldn't verify where this request came from. Please try again.";
const BOT_CHECK_FAILED_MESSAGE =
  "We couldn't verify this request. Please try again in a moment.";

/**
 * BugReport.id is Prisma `@default(cuid())` (cuid v1: `c` + base36 timestamp +
 * counter + pid/host fingerprint + random). Mint the same shape in-process for
 * a honeypot hit so the JSON id matches a real row without a database write.
 * The counter is local to this module; it does not share Prisma's counter.
 */
const CUID_BLOCK = 4;
const CUID_DISCRETE = 36 ** CUID_BLOCK;

function cuidPad(value: string, size: number): string {
  const padded = `000000000${value}`;
  return padded.slice(padded.length - size);
}

function cuidFingerprint(): string {
  let host = 'hostname';
  try {
    host = hostname();
  } catch {
    host =
      process.env._CLUSTER_NETWORK_NAME_ ||
      process.env.COMPUTERNAME ||
      'hostname';
  }
  const pid = cuidPad(process.pid.toString(36), 2);
  const hostId = cuidPad(
    host
      .split('')
      .reduce((sum, char) => sum + char.charCodeAt(0), host.length + 36)
      .toString(36),
    2,
  );
  return pid + hostId;
}

const bugReportFingerprint = cuidFingerprint();
let bugReportCuidCounter = 0;

function newBugReportId(): string {
  bugReportCuidCounter =
    bugReportCuidCounter < CUID_DISCRETE ? bugReportCuidCounter : 0;
  const counter = bugReportCuidCounter;
  bugReportCuidCounter += 1;
  const block = () =>
    cuidPad(randomInt(0, CUID_DISCRETE).toString(36), CUID_BLOCK);
  return (
    'c' +
    Date.now().toString(36) +
    cuidPad(counter.toString(36), CUID_BLOCK) +
    bugReportFingerprint +
    block() +
    block()
  );
}

function recorded(id: string): NextResponse {
  return NextResponse.json({ success: true, id }, { status: 201 });
}

function unavailable(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 503 });
}

function textLength(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  return value.trim().length;
}

/**
 * A field that the client omitted or sent as JSON null keeps today's default.
 * Any other non-string (number, boolean, object, array) is a malformed
 * submission. Coercing it to null would skip the shared validator and store
 * type BUG / no severity / a dropped contact field.
 */
function presentNonString(value: unknown): boolean {
  return value != null && typeof value !== 'string';
}

/**
 * Keep the fields the widget captures. Drop QA and error-boundary markers
 * so a signed-out caller cannot classify the row as an admin QA report.
 */
function publicPageContext(
  ctx: BugReportPageContext | null,
): BugReportPageContext | null {
  if (!ctx) return null;
  const out: BugReportPageContext = {};
  if (ctx.pathname) out.pathname = ctx.pathname;
  if (ctx.pageUrl) out.pageUrl = ctx.pageUrl;
  if (ctx.userAgent) out.userAgent = ctx.userAgent;
  if (ctx.capturedAt) out.capturedAt = ctx.capturedAt;
  if (ctx.viewport) out.viewport = ctx.viewport;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * POST /api/public/bug-reports
 *
 * Signed-out bug / feedback reports (#2341). Writes the same BugReport row
 * the organizer triage inbox already reads. GitHub publication stays a
 * manual triage step; this route never imports or calls the mirror.
 *
 * Signed-in and demo submissions stay on submitBugReportAction.
 * Screenshot upload stays on the UploadThing route (signed-in / demo only).
 *
 * Abuse controls:
 * - publicSensitive rate limit (5/min, stricter than publicBurst, fail closed)
 * - missing IP (`clientIpFromRequest` → "unknown" or blank) returns 503
 *   before the rate limiter, so the shared "unknown" bucket never accumulates
 * - assertNotBot({ failClosedOnError: true }) before any DB write, including
 *   a honeypot hit, so the bot check is not a tell. reason "bot" is 403.
 *   reason "classifier_error" is 503 through unavailable(), same JSON shape
 *   as a missing IP. Both write nothing.
 * - hard caps on title, description, name, and email
 * - present non-string type, severity, pageUrl, reporterName, or
 *   reporterEmail returns 422 before normalize when `website` is empty.
 *   Omitted and JSON null still use the same defaults. A filled string
 *   honeypot skips those five checks so a non-string type or severity
 *   still reaches the camouflage 201 below. An invalid type or severity
 *   string still returns 422 on both paths.
 * - honeypot `website` then returns the same 201 `{ success, id }` as a real
 *   write and writes nothing. It does not skip the IP, rate-limit, parse,
 *   BotID, screenshot, or size-cap guards above.
 */
export async function POST(request: NextRequest) {
  try {
    const ip = clientIpFromRequest(request);
    if (ip.trim() === '' || ip === 'unknown') {
      return unavailable(MISSING_IP_MESSAGE);
    }
    const rl = await checkRateLimitPreset(
      'public:bug-report',
      ip,
      'publicSensitive',
    );
    if (!rl.allowed) {
      return rateLimitResponse(rl);
    }

    const body = await parseBody(publicBugReportBodySchema, request, {
      message: 'Invalid request body.',
    });
    if (body instanceof Response) return body;

    let bot: Awaited<ReturnType<typeof assertNotBot>>;
    try {
      bot = await assertNotBot({ failClosedOnError: true });
    } catch {
      return unavailable(BOT_CHECK_FAILED_MESSAGE);
    }
    if (!bot.ok) {
      // The helper catches classifier failures and returns them. That is
      // an outage, not a bot, so it must not become a 403.
      if (bot.reason === 'classifier_error') {
        return unavailable(BOT_CHECK_FAILED_MESSAGE);
      }
      return errorResponse('ERR_AUTH_002', { message: bot.error });
    }

    const screenshot =
      typeof body.screenshotUrl === 'string' ? body.screenshotUrl.trim() : '';
    if (screenshot.length > 0) {
      return errorResponse('ERR_API_001', {
        message: 'Screenshot upload is available only when you are signed in.',
      });
    }

    const titleLen = textLength(body.title);
    const descriptionLen = textLength(body.description);
    if (titleLen == null || titleLen === 0 || titleLen > TITLE_MAX) {
      return errorResponse('ERR_API_001', {
        message: `Title must be ${TITLE_MAX} characters or fewer.`,
      });
    }
    if (
      descriptionLen == null ||
      descriptionLen === 0 ||
      descriptionLen > DESCRIPTION_MAX
    ) {
      return errorResponse('ERR_API_001', {
        message: `Description must be ${DESCRIPTION_MAX.toLocaleString()} characters or fewer.`,
      });
    }
    const nameLen = textLength(body.reporterName);
    if (nameLen != null && nameLen > NAME_MAX) {
      return errorResponse('ERR_API_001', {
        message: `Name must be ${NAME_MAX} characters or fewer.`,
      });
    }
    const emailLen = textLength(body.reporterEmail);
    if (emailLen != null && emailLen > EMAIL_MAX) {
      return errorResponse('ERR_API_001', {
        message: `Email must be ${EMAIL_MAX} characters or fewer.`,
      });
    }

    // A filled honeypot must reach the 201 below even when type or severity
    // is not a string. Rejecting that body here would make the hidden field
    // observable. Empty honeypot submissions keep these 422s.
    const honeypotFilled =
      typeof body.website === 'string' && body.website.length > 0;
    if (!honeypotFilled) {
      if (presentNonString(body.type)) {
        return errorResponse('ERR_API_001', {
          message: 'Type must be BUG or FEEDBACK.',
        });
      }
      if (presentNonString(body.severity)) {
        return errorResponse('ERR_API_001', {
          message: 'Severity must be LOW, MEDIUM, HIGH, or CRITICAL.',
        });
      }
      if (presentNonString(body.pageUrl)) {
        return errorResponse('ERR_API_001', {
          message: 'Page URL must be a string.',
        });
      }
      if (presentNonString(body.reporterName)) {
        return errorResponse('ERR_API_001', {
          message: 'Name must be a string.',
        });
      }
      if (presentNonString(body.reporterEmail)) {
        return errorResponse('ERR_API_001', {
          message: 'Email must be a string.',
        });
      }
    }

    let normalized;
    try {
      normalized = normalizeCreateBugReportInput({
        title: body.title as string,
        description: body.description as string,
        type: typeof body.type === 'string' ? body.type : null,
        severity: typeof body.severity === 'string' ? body.severity : null,
        pageUrl: typeof body.pageUrl === 'string' ? body.pageUrl : null,
        pageContext: body.pageContext,
        reporterName:
          typeof body.reporterName === 'string' ? body.reporterName : null,
        reporterEmail:
          typeof body.reporterEmail === 'string' ? body.reporterEmail : null,
      });
    } catch (err) {
      if (
        err instanceof InputSecurityError ||
        err instanceof ModerationError ||
        err instanceof HttpUrlValidationError
      ) {
        return errorResponse('ERR_API_001', { message: err.message });
      }
      throw err;
    }

    const website = typeof body.website === 'string' ? body.website : '';
    if (website.length > 0) {
      return recorded(newBugReportId());
    }

    const pageContext = publicPageContext(normalized.pageContext);
    const created = await prisma.bugReport.create({
      data: {
        title: normalized.title,
        description: normalized.description,
        pageUrl: normalized.pageUrl,
        pageContext:
          pageContext === null
            ? Prisma.JsonNull
            : (pageContext as Prisma.InputJsonValue),
        screenshotUrl: null,
        reporterName: normalized.reporterName,
        reporterEmail: normalized.reporterEmail,
        reporterClerkId: null,
        eventId: null,
        status: normalized.status,
        type: normalized.type,
        severity: normalized.severity,
      },
      select: { id: true },
    });

    try {
      revalidatePath(TRIAGE_PATH);
    } catch (error) {
      log.error('public bug report revalidate failed', error);
    }

    log.info('public bug report recorded', { id: created.id });
    return recorded(created.id);
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    log.error('public bug report failed', err);
    return errorResponseFromUnknown(err, 'ERR_API_004', {
      message: 'Something went wrong. Please try again.',
    });
  }
}
