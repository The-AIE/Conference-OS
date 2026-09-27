/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireAdminApi } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";
import { createLogger } from "@/lib/logger";
import {
  describeError,
  isMeetupRecordingsSyncEnabled,
  MEETUP_RECORDINGS_SYNC_ENV,
  syncMeetupRecordings,
} from "@/lib/meetup-recordings";

const log = createLogger("meetup-recordings-sync");

/**
 * Adds All Things AI (Live) Meetup recordings from the public YouTube channel
 * as past VIRTUAL events (see src/lib/meetup-recordings). Same contract as
 * /api/meetup/sync, the Meetup schedule sync: Vercel Cron calls GET with
 * `Authorization: Bearer $CRON_SECRET` (vercel.json `crons`); an admin can call
 * GET or POST from a signed-in session. `?dryRun=1` fetches and matches but
 * writes nothing.
 *
 * Off unless MEETUP_RECORDINGS_SYNC_ENABLED=1 is set on the deployment, because
 * vercel.json crons fire on every project built from this repo and only the
 * All Things AI install should grow these events.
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

function isDryRun(req: NextRequest): boolean {
  const value = req.nextUrl.searchParams.get("dryRun");
  return value === "1" || value === "true";
}

async function handleSync(req: NextRequest): Promise<NextResponse> {
  const authError = await authorize(req);
  if (authError) return authError;

  if (!isMeetupRecordingsSyncEnabled()) {
    log.warn("meetup_recordings_sync_disabled", { env: MEETUP_RECORDINGS_SYNC_ENV });
    return NextResponse.json({
      success: true,
      enabled: false,
      reason: `${MEETUP_RECORDINGS_SYNC_ENV} is not set on this deployment`,
    });
  }

  const dryRun = isDryRun(req);
  try {
    const result = await syncMeetupRecordings({ db: prisma, dryRun });
    log.info("meetup_recordings_sync", {
      dryRun,
      backfilled: result.backfilled.length,
      added: result.added.length,
      unmatched: result.unmatched.length,
    });
    return NextResponse.json({ success: true, enabled: true, ...result });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    // Code + identifier-shaped details only (ContentSyncError never carries
    // upstream text). Never echo err.message to the caller.
    const { code, details } = describeError(err);
    log.error("Meetup recordings sync failed", err, { code, details, dryRun });
    return NextResponse.json(
      { success: false, error: "Meetup recordings sync failed", code },
      { status: 502 },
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

// Vercel Cron uses GET; scripted/admin callers may use either. Both are gated
// identically by authorize().
export async function GET(req: NextRequest) {
  try {
    return await handleSync(req);
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
