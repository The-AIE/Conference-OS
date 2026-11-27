/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireAdminApi } from "@/lib/auth";
import { syncMeetupEvents } from "@/lib/meetup";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

/**
 * Pulls upcoming events from the deployment's Meetup iCal feed and upserts
 * MeetupEvent rows keyed on meetupId. Protected by either an admin
 * session or the CRON_SECRET bearer token (same convention as
 * src/app/api/comms/ticklers/route.ts) so Vercel Cron / Inngest can call
 * it without a Clerk session.
 *
 * MEETUP_ICAL_URL must be an https www.meetup.com /<group>/events/ical/
 * URL. A missing or malformed value fails the request and does not fetch.
 */
const MEETUP_ICAL_URL_ENV = "MEETUP_ICAL_URL";
const MEETUP_ICAL_URL_PATTERN =
  /^https:\/\/www\.meetup\.com\/[a-z0-9]+(?:-[a-z0-9]+)*\/events\/ical\/$/;

function configuredIcalUrl(): string | null {
  const value = process.env[MEETUP_ICAL_URL_ENV]?.trim() ?? "";
  return MEETUP_ICAL_URL_PATTERN.test(value) ? value : null;
}
function verifyCronSecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const prefix = "Bearer ";
  const token = provided.startsWith(prefix) ? provided.slice(prefix.length) : provided;
  if (token.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

async function authorize(req: NextRequest): Promise<NextResponse | null> {
  const authHeader = req.headers.get("authorization");
  if (verifyCronSecret(authHeader, process.env.CRON_SECRET)) return null;
  return requireAdminApi();
}

async function handleSync(req: NextRequest): Promise<NextResponse> {
  const authError = await authorize(req);
  if (authError) return authError;

  const icalUrl = configuredIcalUrl();
  if (!icalUrl) {
    return NextResponse.json(
      { success: false, error: "Meetup sync is not configured", code: "MEETUP_NOT_CONFIGURED" },
      { status: 503 },
    );
  }

  try {
    const result = await syncMeetupEvents(icalUrl);
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    // Log full error server-side only — never echo err.message to the
    // caller (can leak internal URLs, stack-adjacent text, or credentials).
    // eslint-disable-next-line no-console -- spy-tested (#1322)
    console.error("Meetup sync failed", err);
    return NextResponse.json(
      { success: false, error: "Meetup sync failed" },
      { status: 502 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    return await handleSync(req);
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

// Vercel Cron / manual browser-triggered runs use GET; Inngest and
// scripted callers use POST. Both are gated identically by authorize().
export async function GET(req: NextRequest) {
  try {
    return await handleSync(req);
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
