/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { validateApiKey, type ApiAuthResult } from '@/lib/api-auth';
import { resolveCurrentIdentity } from '@/lib/auth';
import { requireEventCheckinAccessApi } from '@/lib/checkin-access';
import {
  redactCheckinAttendeeEmail,
  type CheckinAudience,
} from '@/lib/checkin-event-role';
import { errorResponse } from '@/lib/errors';
import type { IdentityResolution } from '@/lib/identity/types';
import { reconcileCheckInBatch, reconcileCheckInScan } from '@/lib/checkin-reconciliation';
import {
  MAX_CHECK_IN_BATCH_SIZE,
  type CheckInScanResult,
} from '@/lib/checkin-contract';
import { isNextControlFlowError, parseBody } from '@/lib/api-validation';

const log = createLogger("slug-checkin-route");

const checkInBodySchema = z.object({
  eventId: z.string().optional(),
  scans: z.unknown().optional(),
  qrCode: z.unknown().optional(),
  registrationId: z.unknown().optional(),
});

interface CheckInResponse {
  success: boolean;
  message: string;
  data?: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    avatarUrl: string | null;
    ticketTypeName: string;
    status: string;
    checkInAt: string;
  };
}

type CheckInAuthorization =
  | { kind: 'api_key'; auth: ApiAuthResult }
  | { kind: 'organizer'; identity: IdentityResolution }
  | NextResponse;

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;

  try {
    return new URL(origin).origin === request.nextUrl.origin;
  } catch {
    return false;
  }
}

async function authorizePost(request: NextRequest): Promise<CheckInAuthorization> {
  // An explicitly supplied Bearer header always takes the established API-key
  // path. Invalid machine credentials must never fall through to a browser
  // session, which would weaken the existing external API boundary.
  if (request.headers.has('authorization')) {
    const auth = await validateApiKey(request, 'checkin:write');
    return auth instanceof NextResponse
      ? auth
      : { kind: 'api_key', auth };
  }

  // The organizer scanner uses its Clerk session. Route Handlers do not get
  // Server Action origin checks automatically, so require same-origin before
  // accepting the session cookie.
  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { success: false, message: 'Organizer check-in requests must be same-origin' },
      { status: 403 }
    );
  }

  // Same-origin session only. Event membership is checked after the slug
  // resolves, so a global checkin role cannot scan a different event.
  const identity = await resolveCurrentIdentity();
  if (identity.status === 'unconfigured' || identity.status === 'transient_error') {
    return errorResponse('ERR_AUTH_003');
  }
  if (identity.status === 'unauthenticated') {
    return errorResponse('ERR_AUTH_001');
  }
  return { kind: 'organizer', identity };
}

function apiKeyCanAccessEvent(
  authorization: Exclude<CheckInAuthorization, NextResponse>,
  eventId: string
): boolean {
  return (
    authorization.kind !== 'api_key' ||
    authorization.auth.eventId === null ||
    authorization.auth.eventId === eventId
  );
}

function presentedQrCode(scan: unknown): string | undefined {
  if (!scan || typeof scan !== 'object') return undefined;
  const value = (scan as { qrCode?: unknown }).qrCode;
  return typeof value === 'string' ? value : undefined;
}

function redactScanResult(
  audience: CheckinAudience,
  scan: unknown,
  result: CheckInScanResult,
): CheckInScanResult {
  if (!result.attendee) return result;
  return {
    ...result,
    attendee: redactCheckinAttendeeEmail(audience, presentedQrCode(scan), result.attendee),
  };
}

function legacyResponse(
  result: CheckInScanResult,
  audience: CheckinAudience | null,
  qrCode: unknown,
): NextResponse<CheckInResponse> {
  const attendee =
    result.attendee && audience
      ? redactCheckinAttendeeEmail(
          audience,
          typeof qrCode === 'string' ? qrCode : undefined,
          result.attendee,
        )
      : result.attendee;
  if (result.status === 'checked_in' || result.status === 'already_checked_in') {
    return NextResponse.json(
      {
        success: true,
        message: result.message,
        data: attendee!,
      },
      { status: 200 }
    );
  }

  const status = result.status === 'not_found' ? 404 : 400;
  return NextResponse.json(
    { success: false, message: result.message },
    { status }
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
): Promise<NextResponse> {
  try {
    const { slug } = await params;
    const authorization = await authorizePost(request);
    if (authorization instanceof NextResponse) return authorization;

    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) {
      return NextResponse.json(
        { success: false, message: 'Event not found' },
        { status: 404 }
      );
    }
    if (!apiKeyCanAccessEvent(authorization, event.id)) {
      return NextResponse.json(
        { success: false, message: 'API key is not authorized for this event' },
        { status: 403 }
      );
    }
    let checkinAudience: CheckinAudience | null = null;
    if (authorization.kind === 'organizer') {
      const gate = await requireEventCheckinAccessApi(event.id, authorization.identity);
      if (gate instanceof NextResponse) return gate;
      checkinAudience = gate.audience;
    }

    const parsed = await parseBody(checkInBodySchema, request, {
      envelope: "legacy",
    });
    if (parsed instanceof Response) return parsed as NextResponse;

    if (parsed.eventId !== undefined && parsed.eventId !== event.id) {
      return errorResponse("ERR_AUTH_002");
    }

    if (parsed.scans !== undefined) {
      if (
        !Array.isArray(parsed.scans) ||
        parsed.scans.length === 0 ||
        parsed.scans.length > MAX_CHECK_IN_BATCH_SIZE
      ) {
        return NextResponse.json(
          {
            success: false,
            message: `scans must contain between 1 and ${MAX_CHECK_IN_BATCH_SIZE} items`,
          },
          { status: 400 }
        );
      }

      const reconciled = await reconcileCheckInBatch(event.id, parsed.scans);
      const scans = parsed.scans;
      const audience = checkinAudience;
      const results = audience
        ? reconciled.map((result, index) =>
            redactScanResult(audience, scans[index], result),
          )
        : reconciled;
      return NextResponse.json(
        {
          success: true,
          data: {
            results,
            summary: {
              checkedIn: results.filter((result) => result.status === 'checked_in').length,
              duplicates: results.filter(
                (result) => result.status === 'already_checked_in'
              ).length,
              conflicts: results.filter((result) =>
                ['conflict', 'not_found', 'invalid'].includes(result.status)
              ).length,
            },
          },
        },
        { status: 200 }
      );
    }

    if (!parsed.qrCode && !parsed.registrationId) {
      return NextResponse.json(
        { success: false, message: 'Either qrCode or registrationId is required' },
        { status: 400 }
      );
    }

    const result = await reconcileCheckInScan(event.id, {
      clientScanId: 'single-request',
      scannedAt: new Date().toISOString(),
      qrCode: parsed.qrCode as string | undefined,
      registrationId: parsed.registrationId as string | undefined,
    });
    return legacyResponse(result, checkinAudience, parsed.qrCode);
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error('Check-in API failed');
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
): Promise<NextResponse> {
  try {
    const { slug } = await params;
    const auth = await validateApiKey(request, 'checkin:write');
    if (auth instanceof NextResponse) return auth;

    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!event) {
      return NextResponse.json(
        { success: false, message: 'Event not found' },
        { status: 404 }
      );
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return NextResponse.json(
        { success: false, message: 'API key is not authorized for this event' },
        { status: 403 }
      );
    }

    const [total, checkedIn] = await Promise.all([
      prisma.registration.count({
        where: { eventId: event.id, status: { not: 'CANCELLED' } },
      }),
      prisma.registration.count({
        where: { eventId: event.id, status: 'CHECKED_IN' },
      }),
    ]);
    const remaining = total - checkedIn;

    return NextResponse.json(
      {
        success: true,
        data: {
          total,
          checkedIn,
          remaining,
          percentage: total === 0 ? 0 : Math.round((checkedIn / total) * 100),
        },
      },
      { status: 200 }
    );
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error('Check-in stats API failed');
    return NextResponse.json(
      { success: false, message: 'Internal server error' },
      { status: 500 }
    );
  }
}
