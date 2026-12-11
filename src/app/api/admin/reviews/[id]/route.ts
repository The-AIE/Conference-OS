/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { moderateSessionReview } from "@/lib/feedback-moderation";
import { requireAdminApi } from "@/lib/auth";
import { parseBody } from "@/lib/api-validation";
import { appError, errorResponse, errorResponseFromUnknown } from "@/lib/errors";

const ALLOWED_STATUS = new Set(["PENDING", "APPROVED", "REJECTED"]);

// Existing handler silently ignored invalid status / non-boolean highlight.
// Preprocess drops those values instead of 422ing.
const patchReviewFieldsSchema = z
  .object({
    status: z.preprocess(
      (value) =>
        typeof value === "string" && ALLOWED_STATUS.has(value)
          ? value
          : undefined,
      z.enum(["PENDING", "APPROVED", "REJECTED"]).optional()
    ),
    isHighlighted: z.preprocess(
      (value) => (typeof value === "boolean" ? value : undefined),
      z.boolean().optional()
    ),
  })
  .passthrough();

// Old handler did `const body = await req.json()` then read fields off it.
// JSON primitives/arrays therefore no-op'd (no .status / .isHighlighted).
// JSON null is different: `body.status` threw TypeError on origin/main.
const patchReviewBodySchema = z.preprocess((value) => {
  if (value === null) {
    // Replicate the old `body.status` read so try/catch still produces 500.
    return (value as unknown as { status?: unknown }).status;
  }
  return typeof value === "object" && !Array.isArray(value) ? value : {};
}, patchReviewFieldsSchema);

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authError = await requireAdminApi();
    if (authError) return authError;

    const { id } = await params;
    const parsed = await parseBody(patchReviewBodySchema, req);
    if (parsed instanceof Response) return parsed;

    const data: Record<string, unknown> = {};
    if (parsed.status) data.status = parsed.status;
    if (parsed.isHighlighted !== undefined) {
      data.isHighlighted = parsed.isHighlighted;
    }

    // Preserve the existing empty/ignored PATCH response and no-op semantics.
    if (Object.keys(data).length === 0) {
      return NextResponse.json(await prisma.sessionReview.update({ where: { id }, data }));
    }
    const existing = await prisma.sessionReview.findFirst({ where: { id }, select: { session: { select: { eventId: true } } } });
    if (!existing) return errorResponse("ERR_DB_003");
    const eventId = existing.session.eventId;
    const review = await prisma.$transaction(async tx => {
      try {
        await moderateSessionReview(tx, eventId, id, { status: parsed.status, isHighlighted: parsed.isHighlighted }, null, { kind: "organizer" });
      } catch (err) {
        if (err instanceof Error && err.message === "not_found: Feedback not found") {
          throw appError("ERR_DB_003", { cause: err });
        }
        throw err;
      }
      // Web API retains its scalar response, separate from MCP's protected projection.
      return tx.sessionReview.findFirst({ where: { id, session: { eventId } } });
    });

    if (!review) return errorResponse("ERR_DB_003");
    return NextResponse.json(review);
  } catch (err) {
    return errorResponseFromUnknown(err);
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const authError = await requireAdminApi();
    if (authError) return authError;

    const { id } = await params;
    await prisma.sessionReview.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponseFromUnknown(err);
  }
}
