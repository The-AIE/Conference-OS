/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Export SavedSegment membership as formula-safe CSV (#475).
 * Compiles the stored definition server-side via #423 (`buildSegmentRegistrationWhere`)
 * and reuses the report library's RFC-4180 + formula neutralization helpers.
 */

import type { PrismaClient } from "@prisma/client";
import { tzDateTime } from "@/lib/format-time";
import { csvFilename, toCsv } from "@/lib/reports/csv";
import {
  REPORT_EXPORT_LIMIT,
  type ReportColumn,
  type ReportResult,
  type ReportRow,
} from "@/lib/reports/types";
import {
  buildSegmentRegistrationWhere,
  parseSegmentDefinition,
} from "@/lib/segments";

/** Align with Attendees report columns where practical. */
const SEGMENT_EXPORT_COLUMNS: ReportColumn[] = [
  { key: "firstName", label: "First Name" },
  { key: "lastName", label: "Last Name" },
  { key: "email", label: "Email" },
  { key: "organization", label: "Organization" },
  { key: "jobTitle", label: "Job Title" },
  { key: "ticketType", label: "Ticket Type" },
  { key: "status", label: "Status" },
  { key: "checkedIn", label: "Checked In" },
  { key: "checkInAt", label: "Check-in Time" },
  { key: "registeredAt", label: "Registered" },
];

export type SegmentExportDb = Pick<
  PrismaClient,
  "event" | "savedSegment" | "registration" | "auditLog"
>;

export type SegmentExportSuccess = {
  ok: true;
  csv: string;
  filename: string;
  segmentId: string;
  segmentName: string;
  rowCount: number;
  truncated: boolean;
  limit: number;
  result: ReportResult;
};

export type SegmentExportFailure = {
  ok: false;
  error: string;
  code: "not_found" | "bad_request" | "invalid_definition";
};

export type SegmentExportResult = SegmentExportSuccess | SegmentExportFailure;

export interface ExportSegmentMembershipInput {
  eventSlug: string;
  segmentId: string;
  actorId: string;
  /** Optional client IP for the audit trail. */
  ip?: string | null;
  /** Override export cap (tests). Defaults to REPORT_EXPORT_LIMIT. */
  limit?: number;
}

/**
 * Load a SavedSegment for the event, compile its definition server-side,
 * materialize matching registrations as CSV, and write an AuditLog entry.
 */
export async function exportSegmentMembership(
  db: SegmentExportDb,
  input: ExportSegmentMembershipInput
): Promise<SegmentExportResult> {
  const limit = input.limit ?? REPORT_EXPORT_LIMIT;

  const event = await db.event.findUnique({
    where: { slug: input.eventSlug },
    select: { id: true, slug: true, name: true, timezone: true },
  });
  if (!event) {
    return { ok: false, error: "Event not found", code: "not_found" };
  }

  if (!input.segmentId?.trim()) {
    return {
      ok: false,
      error: "segmentId is required",
      code: "bad_request",
    };
  }

  const segment = await db.savedSegment.findFirst({
    where: {
      id: input.segmentId,
      eventId: event.id,
    },
    select: {
      id: true,
      name: true,
      definition: true,
      eventId: true,
    },
  });

  if (!segment) {
    return {
      ok: false,
      error: "Segment not found for this event",
      code: "not_found",
    };
  }

  const parsed = parseSegmentDefinition(segment.definition);
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      code: "invalid_definition",
    };
  }

  let where;
  try {
    where = buildSegmentRegistrationWhere(event.id, parsed.value);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Invalid segment filter definition",
      code: "invalid_definition",
    };
  }

  const registrations = await db.registration.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      jobTitle: true,
      status: true,
      checkInAt: true,
      createdAt: true,
      ticketType: { select: { name: true } },
    },
  });

  const truncated = registrations.length > limit;
  const bounded = registrations.slice(0, limit);
  const timezone = event.timezone || "UTC";

  const rows: ReportRow[] = bounded.map((registration) => ({
    __rowId: registration.id,
    firstName: registration.firstName,
    lastName: registration.lastName,
    email: registration.email,
    organization: registration.organization ?? "",
    jobTitle: registration.jobTitle ?? "",
    ticketType: registration.ticketType.name,
    status: registration.status,
    checkedIn: registration.checkInAt ? "Yes" : "No",
    checkInAt: registration.checkInAt
      ? tzDateTime(registration.checkInAt, timezone)
      : "",
    registeredAt: tzDateTime(registration.createdAt, timezone),
  }));

  const result: ReportResult = {
    key: "segment-export",
    title: segment.name,
    columns: SEGMENT_EXPORT_COLUMNS,
    rows,
    rowCount: rows.length,
    truncated,
    limit,
    summary: [
      { label: "Matching rows", value: rows.length },
      ...(truncated
        ? [
            {
              label: "Truncated",
              value: `Capped at ${limit} rows`,
            },
          ]
        : []),
    ],
    generatedAt: new Date().toISOString(),
    note: truncated
      ? `Export capped at ${limit} rows; narrow the segment filters to export the rest.`
      : undefined,
  };

  const filename = csvFilename(`segment-${segment.name}`, event.slug);

  await db.auditLog.create({
    data: {
      actorType: "HUMAN",
      actorId: input.actorId,
      action: "segment.export_csv",
      entityType: "SavedSegment",
      entityId: segment.id,
      ip: input.ip ?? null,
      diff: {
        eventId: event.id,
        eventSlug: event.slug,
        segmentName: segment.name,
        rowCount: rows.length,
        truncated,
        limit,
      },
    },
  });

  return {
    ok: true,
    csv: toCsv(result),
    filename,
    segmentId: segment.id,
    segmentName: segment.name,
    rowCount: rows.length,
    truncated,
    limit,
    result,
  };
}

/** Columns used by segment CSV exports (aligned with Attendees report). */
export function segmentExportColumns(): ReportColumn[] {
  return SEGMENT_EXPORT_COLUMNS.slice();
}

export { REPORT_EXPORT_LIMIT };
