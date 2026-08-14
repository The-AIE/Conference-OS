/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireAdminApi } from "@/lib/auth";
import { syncMeetupEvents } from "@/lib/meetup";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

/**
 * Pulls upcoming events for the all-things-ai-live Meetup group (via the
 * group's public iCal feed — see src/lib/meetup.ts for why) and upserts
 * MeetupEvent rows keyed on meetupId. Protected by either an admin
 * session or the CRON_SECRET bearer token (same convention as
 * src/app/api/comms/ticklers/route.ts) so Vercel Cron / Inngest can call
 * it without a Clerk session.
 */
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

  try {
    const result = await syncMeetupEvents();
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
