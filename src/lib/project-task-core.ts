/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure Production Hub (#969 schema / #970 MVP) helpers: board grouping,
 * sortOrder placement, status-derived fields, and form validation. No
 * Prisma import — mirrors the enum string unions directly (same pattern as
 * {@link EVENT_MEMBER_ROLES} in `authz.ts`) so this module stays free of
 * `@prisma/client` generate-order coupling for pure unit tests. Shared by
 * the Projects board/list UI, server actions, and unit tests.
 */

import { z } from "zod";

// ─── Enums (mirror prisma/schema.prisma's Project* enums) ────────────────

export const PROJECT_TASK_STATUSES = [
  "TODO",
  "IN_PROGRESS",
  "BLOCKED",
  "DONE",
] as const;
export type ProjectTaskStatusValue = (typeof PROJECT_TASK_STATUSES)[number];

export const PROJECT_TASK_STATUS_LABELS: Record<ProjectTaskStatusValue, string> = {
  TODO: "To do",
  IN_PROGRESS: "In progress",
  BLOCKED: "Blocked",
  DONE: "Done",
};

export const PROJECT_TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH"] as const;
export type ProjectTaskPriorityValue = (typeof PROJECT_TASK_PRIORITIES)[number];

export const PROJECT_TASK_PRIORITY_LABELS: Record<ProjectTaskPriorityValue, string> = {
  LOW: "Low",
  MEDIUM: "Medium",
  HIGH: "High",
};

export const PROJECT_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export type ProjectStatusValue = (typeof PROJECT_STATUSES)[number];

export const PROJECT_MILESTONE_STATUSES = ["OPEN", "DONE"] as const;
export type ProjectMilestoneStatusValue = (typeof PROJECT_MILESTONE_STATUSES)[number];

export function isProjectTaskStatus(
  value: string | null | undefined
): value is ProjectTaskStatusValue {
  return (
    typeof value === "string" &&
    (PROJECT_TASK_STATUSES as readonly string[]).includes(value)
  );
}

export function isProjectTaskPriority(
  value: string | null | undefined
): value is ProjectTaskPriorityValue {
  return (
    typeof value === "string" &&
    (PROJECT_TASK_PRIORITIES as readonly string[]).includes(value)
  );
}

// ─── Board grouping + sort ─────────────────────────────────────────────────

export interface ProjectTaskLike {
  id: string;
  status: ProjectTaskStatusValue;
  sortOrder: number;
  createdAt: string | Date;
  assigneeClerkId?: string | null;
}

/** Stable sort within a column: sortOrder ascending, createdAt as tiebreak. */
export function sortProjectTasks<T extends ProjectTaskLike>(
  tasks: readonly T[]
): T[] {
  return [...tasks].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const at = new Date(a.createdAt).getTime();
    const bt = new Date(b.createdAt).getTime();
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Group tasks into board columns in {@link PROJECT_TASK_STATUSES} order.
 * Every status key is always present (possibly empty) so the board never
 * has to guard for a missing column.
 */
export function groupProjectTasksByStatus<T extends ProjectTaskLike>(
  tasks: readonly T[]
): Record<ProjectTaskStatusValue, T[]> {
  const grouped: Record<ProjectTaskStatusValue, T[]> = {
    TODO: [],
    IN_PROGRESS: [],
    BLOCKED: [],
    DONE: [],
  };
  for (const task of tasks) {
    if (isProjectTaskStatus(task.status)) {
      grouped[task.status].push(task);
    }
  }
  for (const status of PROJECT_TASK_STATUSES) {
    grouped[status] = sortProjectTasks(grouped[status]);
  }
  return grouped;
}

/** "My tasks" filter — tasks assigned to a specific Clerk user id. */
export function filterMyProjectTasks<T extends ProjectTaskLike>(
  tasks: readonly T[],
  clerkUserId: string | null | undefined
): T[] {
  if (!clerkUserId) return [];
  return tasks.filter((t) => t.assigneeClerkId === clerkUserId);
}

// ─── sortOrder placement (gap-of-10 spacing, midpoint insert, rebalance) ───

export const SORT_ORDER_STEP = 10;

/** sortOrder for appending at the end of a column. */
export function nextAppendSortOrder(existingOrders: readonly number[]): number {
  if (existingOrders.length === 0) return SORT_ORDER_STEP;
  return Math.max(...existingOrders) + SORT_ORDER_STEP;
}

export type SortOrderPlacement =
  | { kind: "ok"; sortOrder: number }
  | { kind: "rebalance" };

/**
 * sortOrder for inserting between two neighbors (either may be absent at a
 * column boundary). Returns `{ kind: "rebalance" }` when the gap between
 * `before` and `after` has been exhausted (no integer strictly between them)
 * — the caller should then persist a full-column {@link rebalanceSortOrders}
 * pass instead of trying to cram another value into a closed gap.
 */
export function computeInsertSortOrder(
  before: number | null | undefined,
  after: number | null | undefined
): SortOrderPlacement {
  if (before == null && after == null) {
    return { kind: "ok", sortOrder: SORT_ORDER_STEP };
  }
  if (before == null) {
    return { kind: "ok", sortOrder: (after as number) - SORT_ORDER_STEP };
  }
  if (after == null) {
    return { kind: "ok", sortOrder: before + SORT_ORDER_STEP };
  }
  if (after <= before) {
    // Defensive: neighbors passed out of order — force a rebalance rather
    // than silently producing a sortOrder that doesn't actually sit between
    // them.
    return { kind: "rebalance" };
  }
  const mid = Math.floor((before + after) / 2);
  if (mid <= before || mid >= after) {
    return { kind: "rebalance" };
  }
  return { kind: "ok", sortOrder: mid };
}

/**
 * Rebalance a full ordered list of task ids to evenly spaced multiples of
 * {@link SORT_ORDER_STEP}, preserving the given order. Pure — callers persist
 * the returned map themselves (a transaction, ideally).
 */
export function rebalanceSortOrders(
  orderedIds: readonly string[]
): Record<string, number> {
  const result: Record<string, number> = {};
  orderedIds.forEach((id, index) => {
    result[id] = (index + 1) * SORT_ORDER_STEP;
  });
  return result;
}

// ─── Status-derived fields ──────────────────────────────────────────────

/**
 * `completedAt` derivation for a task status transition (#970 AC: "Set when
 * status transitions to DONE; cleared if reopened."). Idempotent: staying
 * DONE across an unrelated edit keeps the original timestamp rather than
 * bumping it every save.
 */
export function deriveTaskCompletedAt(
  newStatus: ProjectTaskStatusValue,
  previousStatus: ProjectTaskStatusValue,
  previousCompletedAt: Date | string | null,
  now: Date
): Date | null {
  if (newStatus !== "DONE") return null;
  if (previousStatus === "DONE" && previousCompletedAt) {
    return new Date(previousCompletedAt);
  }
  return now;
}

/** Clear a stale `blockedReason` once a task leaves BLOCKED. */
export function deriveBlockedReason(
  newStatus: ProjectTaskStatusValue,
  requestedBlockedReason: string | null
): string | null {
  if (newStatus !== "BLOCKED") return null;
  const trimmed = requestedBlockedReason?.trim();
  return trimmed ? trimmed : null;
}

// ─── Milestone T-offset display ───────────────────────────────────────────

/**
 * "T-120" / "T+3" / "T-0" style label for a milestone's dueAt relative to
 * the event's start date (schema comment: "UI renders dueAt as a T-offset
 * from the event's start date"). Null when either input is missing/invalid.
 *
 * Diffs UTC CALENDAR DATES (year/month/day components), not raw elapsed
 * milliseconds — the original elapsed-time version could show "T-1" for two
 * timestamps that fall on the exact same UTC calendar date whenever their
 * times-of-day differed by more than 12h, and vice versa near a day
 * boundary. Comparing UTC date components sidesteps that AND avoids DST
 * entirely (UTC has none) — the residual gap (aligning to the event's own
 * timezone rather than UTC) is a real but much smaller inaccuracy, tracked
 * as a documented follow-up rather than fixed here since `Event` doesn't
 * carry an IANA timezone on the fields this function already receives.
 */
export function formatMilestoneOffset(
  dueAt: string | Date | null | undefined,
  eventStartAt: string | Date | null | undefined
): string | null {
  if (!dueAt || !eventStartAt) return null;
  const due = new Date(dueAt);
  const start = new Date(eventStartAt);
  if (Number.isNaN(due.getTime()) || Number.isNaN(start.getTime())) return null;
  const dueUtcMidnight = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const startUtcMidnight = Date.UTC(
    start.getUTCFullYear(),
    start.getUTCMonth(),
    start.getUTCDate()
  );
  const days = Math.round((dueUtcMidnight - startUtcMidnight) / 86_400_000);
  if (days === 0) return "T-0";
  return days > 0 ? `T+${days}` : `T-${Math.abs(days)}`;
}

// ─── Assignee eligibility (#969: "assignees validated against ACTIVE
//     EventMember rows at the application layer") ─────────────────────────

export function isEligibleAssignee(
  activeMemberClerkIds: readonly string[],
  assigneeClerkId: string | null | undefined
): boolean {
  if (!assigneeClerkId) return true; // unassigned is always allowed
  return activeMemberClerkIds.includes(assigneeClerkId);
}

// ─── Form validation ────────────────────────────────────────────────────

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
 * True only if every date/time component round-trips through
 * `Date.UTC(...)` unchanged — catches JS `Date`'s own silent normalization
 * of an out-of-range component (e.g. `Date.UTC(2027, 1, 30)`, "Feb 30",
 * quietly becomes March 2; `Date.UTC(2027, 0, 1, 24)`, hour 24, quietly
 * becomes the next day at midnight) instead of accepting it.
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
