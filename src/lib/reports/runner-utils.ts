/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { tzDateTime } from "@/lib/format-time";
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
