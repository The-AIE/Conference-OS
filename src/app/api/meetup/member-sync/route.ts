/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireAdminApi } from "@/lib/auth";
import { syncLinkedMeetupMembers } from "@/lib/meetup-member-link";
import { isNextControlFlowError } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

const log = createLogger("meetup-member-sync-route");

/**
 * Idempotent Meetup member-link + attendance sync (#279).
 * Gated by admin session or CRON_SECRET (same pattern as /api/meetup/sync).
 */
function verifyCronSecret(
  provided: string | null,
  expected: string | undefined
): boolean {
  if (!provided || !expected) return false;
  const prefix = "Bearer ";
  const token = provided.startsWith(prefix)
    ? provided.slice(prefix.length)
    : provided;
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
    const result = await syncLinkedMeetupMembers();
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    log.error("Meetup member sync failed", err);
    return NextResponse.json(
      { success: false, error: "Meetup member sync failed" },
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

export async function GET(req: NextRequest) {
  try {
    return await handleSync(req);
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
