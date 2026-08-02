/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub (#970/#971) form validation — zod schemas + parse functions for
 * the Project/ProjectTask/ProjectMilestone forms. Split out of `project-task-core.ts` (a
 * fourth cross-vendor review round measured zod adding ~64KB gzip to the
 * client bundle once that module, which the board/list UI also imports for
 * pure display logic, pulled in a zod-based parser too). This module is
 * intended for server-only use (`src/app/.../projects/actions.ts`) — never
 * import it from a Client Component.
 */

import { z } from "zod";
import {
  PROJECT_MILESTONE_STATUSES,
  PROJECT_TASK_PRIORITIES,
  PROJECT_TASK_STATUSES,
  deriveBlockedReason,
  type ProjectMilestoneStatusValue,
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
// Deliberately no numeric `[+-]HH:MM` offsets. The UI sends date-only values;
// callers with offsets must normalize to UTC before validation so component
// round-tripping remains unambiguous.
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?Z?$/;

/** Reject JavaScript's silent normalization of impossible date components. */
function isRoundTrippedUtcDate(
  year: number,
  month1to12: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): boolean {
  // Date.UTC special-cases two-digit years as 1900+year. setUTCFullYear avoids
  // that quirk, so valid values such as year 0099 round-trip correctly.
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
 * Accept only YYYY-MM-DD or bare/Z ISO datetimes whose individual components
 * round-trip unchanged. This rejects loose inputs and impossible values such
 * as Feb 30 or hour 24 instead of accepting Date's normalized result.
 */
export function isValidCalendarDateString(value: string): boolean {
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

// ─── #971 Milestone forms ──────────────────────────────────────────────────

const milestoneFormSchema = z.object({
  name: z.string().trim().min(1, "Milestone name is required").max(160),
  dueAt: isoDateOrEmpty,
  status: z.enum(PROJECT_MILESTONE_STATUSES).optional(),
  sortOrder: z.number().int().min(0).max(1_000_000).optional(),
});

export type MilestoneFormInput = z.input<typeof milestoneFormSchema>;

export type ParsedMilestoneInput = {
  name: string;
  dueAt: Date | null;
  status: ProjectMilestoneStatusValue;
  sortOrder: number | null;
};

export function parseMilestoneInput(
  input: unknown
): { ok: true; value: ParsedMilestoneInput } | { ok: false; error: string } {
  const parsed = milestoneFormSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid milestone",
    };
  }
  const d = parsed.data;
  return {
    ok: true,
    value: {
      name: d.name,
      dueAt: d.dueAt ? new Date(d.dueAt) : null,
      status: d.status ?? "OPEN",
      sortOrder: d.sortOrder ?? null,
    },
  };
}
