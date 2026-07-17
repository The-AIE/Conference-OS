/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdminApi } from "@/lib/auth";

const ALLOWED_STATUS = new Set(["PENDING", "APPROVED", "REJECTED"]);

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAdminApi();
  if (authError) return authError;

  const { id } = await params;
  const body = await req.json();
  const data: Record<string, unknown> = {};
  if (typeof body.status === "string" && ALLOWED_STATUS.has(body.status)) {
    data.status = body.status;
  }
  if (typeof body.isHighlighted === "boolean") {
    data.isHighlighted = body.isHighlighted;
  }

  const review = await prisma.sessionReview.update({
    where: { id },
    data,
  });

  return NextResponse.json(review);
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const authError = await requireAdminApi();
  if (authError) return authError;

  const { id } = await params;
  await prisma.sessionReview.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
