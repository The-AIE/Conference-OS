/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub (#970) form validation — zod schemas + parse functions for
 * the Project/ProjectTask forms. Split out of `project-task-core.ts` (a
 * fourth cross-vendor review round measured zod adding ~64KB gzip to the
 * client bundle once that module, which the board/list UI also imports for
 * pure display logic, pulled in a zod-based parser too). This module is
 * intended for server-only use (`src/app/.../projects/actions.ts`) — never
 * import it from a Client Component.
 */

import { z } from "zod";
import {
  PROJECT_TASK_PRIORITIES,
  PROJECT_TASK_STATUSES,
  deriveBlockedReason,
  type ProjectTaskPriorityValue,
  type ProjectTaskStatusValue,
} from "./project-task-core";

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .or(z.literal(""))
    .nullable();

const projectFormSchema = z.object({
  name: z.string().trim().min(1, "Project name is required").max(160),
  description: optionalTrimmed(2000),
  color: optionalTrimmed(32),
  templateId: optionalTrimmed(64),
});

export type ProjectFormInput = z.input<typeof projectFormSchema>;

export type ParsedProjectInput = {
  name: string;
  description: string | null;
  color: string | null;
  templateId: string | null;
};

export function parseProjectInput(
  input: unknown
): { ok: true; value: ParsedProjectInput } | { ok: false; error: string } {
  const parsed = projectFormSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid project",
    };
  }
  const d = parsed.data;
  return {
    ok: true,
    value: {
      name: d.name,
      description: d.description?.trim() || null,
      color: d.color?.trim() || null,
      templateId: d.templateId?.trim() || null,
    },
  };
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Deliberately no numeric `[+-]HH:MM` offset support — only bare or
// `Z`-suffixed datetimes, so the round-trip check below can compare UTC
// components directly without also having to un-apply an offset. Nothing in
// this codebase's own UI ever sends one (the task form's date inputs are
// always the bare `YYYY-MM-DD` shape); a caller that genuinely needs offset
// support should normalize to UTC before calling this.
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?Z?$/;

/**
 * True only if every date/time component round-trips through a
 * `setUTCFullYear`/`setUTCHours`-built `Date` unchanged — catches JS
 * `Date`'s own silent normalization of an out-of-range component (e.g.
 * "Feb 30" quietly becomes March 2; hour 24 quietly becomes the next day at
 * midnight) instead of accepting it.
 */
function isRoundTrippedUtcDate(
  year: number,
  month1to12: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): boolean {
  // `Date.UTC(year, ...)` (a third cross-vendor review round caught this)
  // special-cases a two-digit `year` as 1900+year — e.g. `Date.UTC(99, 0, 1)`
  // means 1999, not year 99 — so a genuinely valid year like "0099" would
  // round-trip to the WRONG year and get rejected. `setUTCFullYear` has no
  // such special case; starting from an arbitrary epoch and overwriting
  // every field avoids the quirk entirely.
  const roundTrip = new Date(0);
  roundTrip.setUTCFullYear(year, month1to12 - 1, day);
  roundTrip.setUTCHours(hour, minute, second, 0);
  return (
    roundTrip.getUTCFullYear() === year &&
    roundTrip.getUTCMonth() === month1to12 - 1 &&
    roundTrip.getUTCDate() === day &&
    roundTrip.getUTCHours() === hour &&
    roundTrip.getUTCMinutes() === minute &&
    roundTrip.getUTCSeconds() === second
  );
}

/**
 * Strict date/datetime validation — `new Date(v)` alone (the original
 * implementation) accepted garbage like `"0"` (parsed as Jan 2000) and
 * silently normalized an impossible calendar date/time like
 * `"2027-02-30T00:00:00Z"` or `"2027-01-01T24:00:00Z"` into the next real
 * day instead of rejecting it (both shapes were still accepted by an
 * earlier version of this function that only round-tripped the DATE_ONLY
 * branch — caught by a second cross-vendor review round). Requires the
 * exact `YYYY-MM-DD` shape `<input type="date">` sends, or a bare/`Z`
 * ISO datetime, and round-trips every parsed component through
 * {@link isRoundTrippedUtcDate}.
 */
function isValidCalendarDateString(value: string): boolean {
  const dateOnly = value.match(DATE_ONLY_RE);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return isRoundTrippedUtcDate(Number(y), Number(m), Number(d));
  }
  const datetime = value.match(ISO_DATETIME_RE);
  if (datetime) {
    const [, y, m, d, h, min, s] = datetime;
    return isRoundTrippedUtcDate(
      Number(y),
      Number(m),
      Number(d),
      Number(h),
      Number(min),
      s ? Number(s) : 0
    );
  }
  return false;
}

const isoDateOrEmpty = z
  .string()
  .trim()
  .refine((v) => v === "" || isValidCalendarDateString(v), {
    message: "Invalid date",
  })
  .optional()
  .or(z.literal(""))
  .nullable();

const taskFormSchema = z.object({
  title: z.string().trim().min(1, "Task title is required").max(200),
  description: optionalTrimmed(4000),
  status: z.enum(PROJECT_TASK_STATUSES).optional(),
  priority: z.enum(PROJECT_TASK_PRIORITIES).optional(),
  milestoneId: optionalTrimmed(64),
  assigneeClerkId: optionalTrimmed(191),
  startAt: isoDateOrEmpty,
  dueAt: isoDateOrEmpty,
  blockedReason: optionalTrimmed(500),
  tags: z.array(z.string().trim().max(40)).max(20).optional(),
});

export type TaskFormInput = z.input<typeof taskFormSchema>;

export type ParsedTaskInput = {
  title: string;
  description: string | null;
  status: ProjectTaskStatusValue;
  priority: ProjectTaskPriorityValue;
  milestoneId: string | null;
  assigneeClerkId: string | null;
  startAt: Date | null;
  dueAt: Date | null;
  blockedReason: string | null;
  tags: string[];
};

export function parseTaskInput(
  input: unknown
): { ok: true; value: ParsedTaskInput } | { ok: false; error: string } {
  const parsed = taskFormSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid task",
    };
  }
  const d = parsed.data;
  const status = d.status ?? "TODO";
  return {
    ok: true,
    value: {
      title: d.title,
      description: d.description?.trim() || null,
      status,
      priority: d.priority ?? "MEDIUM",
      milestoneId: d.milestoneId?.trim() || null,
      assigneeClerkId: d.assigneeClerkId?.trim() || null,
      startAt: d.startAt ? new Date(d.startAt) : null,
      dueAt: d.dueAt ? new Date(d.dueAt) : null,
      blockedReason: deriveBlockedReason(status, d.blockedReason ?? null),
      tags: d.tags ?? [],
    },
  };
}
