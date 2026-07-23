/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { tzDateTime } from "@/lib/format-time";
import { compileSegmentFilter } from "@/lib/segments";
import { boundReportRows } from "./rows";
import type { RunnerResult } from "./runner-types";
import { REPORT_EXPORT_LIMIT, type ReportRow } from "./types";

export const QUERY_LIMIT = REPORT_EXPORT_LIMIT + 1;

export const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);

export const dt = (date: Date | null | undefined, timezone: string) =>
  date ? tzDateTime(date, timezone) : "";

export function checkInWhere(
  value: string | undefined
): Prisma.RegistrationWhereInput {
  if (value === "Yes") return { checkInAt: { not: null } };
  if (value === "No") return { checkInAt: null };
  return {};
}

/**
 * Typed error for SavedSegment resolution failures so resolveReport can map
 * them to catalog validation errors instead of a generic 500.
 */
export class ReportSegmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportSegmentError";
  }
}

/**
 * Load an event-scoped SavedSegment and compile it to a Registration where
 * clause. Missing / cross-event ids fail closed with a clear error — never
 * silently dump the full population (#474).
 *
 * Returns `null` when no segment filter is requested.
 */
export async function resolveSavedSegmentWhere(
  eventId: string,
  savedSegmentId: string | undefined
): Promise<Prisma.RegistrationWhereInput | null> {
  if (!savedSegmentId) return null;

  const segment = await prisma.savedSegment.findFirst({
    where: { id: savedSegmentId, eventId },
    select: { id: true, definition: true },
  });
  if (!segment) {
    throw new ReportSegmentError(
      "Saved segment not found for this event"
    );
  }

  try {
    return compileSegmentFilter(segment.definition);
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : "invalid segment definition";
    throw new ReportSegmentError(
      `Saved segment definition is invalid: ${detail}`
    );
  }
}

/**
 * AND a pre-compiled segment filter into a Registration where without letting
 * the client supply raw Prisma predicates.
 */
export function andRegistrationWhere(
  base: Prisma.RegistrationWhereInput,
  segmentWhere: Prisma.RegistrationWhereInput | null
): Prisma.RegistrationWhereInput {
  if (!segmentWhere) return base;
  const keys = Object.keys(segmentWhere);
  if (keys.length === 0) return base;
  return { AND: [base, segmentWhere] };
}

export function finalize(
  rows: ReportRow[],
  sourceTruncated = false
): RunnerResult {
  const bounded = boundReportRows(rows);
  return {
    rows: bounded.rows,
    truncated: sourceTruncated || bounded.truncated,
  };
}
