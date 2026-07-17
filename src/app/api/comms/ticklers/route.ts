/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";

function verifySecret(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const prefix = "Bearer ";
  const token = provided.startsWith(prefix) ? provided.slice(prefix.length) : provided;
  if (token.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

/**
 * STUB (NEXT.md 1.2d). The original implementation here sent 7/3/1-day
 * deadline reminder emails against a `SpeakerDeadline` model that was never
 * added to the schema, on a Vercel Cron trigger that was never wired (no
 * vercel.json). schema-delta.md §L supersedes both: reminders move to the
 * generalized `AssetDeadline` model, delivered via Inngest step.sleepUntil()
 * instead of a cron endpoint (see architecture-notes.md "Event-driven
 * design"). §L isn't built in this PR (Queue 1 is stabilize-only; AssetDeadline
 * lands with the SMS suite / Queue 2-3), so this endpoint compiles and
 * responds honestly instead of silently 404ing or referencing a phantom model.
 *
 * TODO(schema-delta §L): once AssetDeadline exists, replace this whole route
 * with an Inngest function (7/3/1-day sleepUntil reminders, email always +
 * SMS when opted in) and delete this file — Vercel Cron / CRON_SECRET is not
 * the delivery mechanism going forward.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!verifySecret(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  return NextResponse.json(
    {
      success: false,
      error: "Not implemented — superseded by AssetDeadline + Inngest (schema-delta §L). See TODO in this file.",
    },
    { status: 501 }
  );
}
