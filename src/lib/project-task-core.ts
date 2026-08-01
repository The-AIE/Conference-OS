/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure Production Hub (#969 schema / #970 MVP) helpers: board grouping,
 * sortOrder placement, and status-derived fields. No Prisma import — mirrors
 * the enum string unions directly (same pattern as {@link EVENT_MEMBER_ROLES}
 * in `authz.ts`) so this module stays free of `@prisma/client` generate-order
 * coupling for pure unit tests.
 *
 * Deliberately ALSO free of any `zod` import (a fourth cross-vendor review
 * round measured zod adding ~64KB gzip to the client bundle once this module
 * is imported from a Client Component) — form validation lives in the
 * server-only `project-task-forms.ts` instead. This file is imported by both
 * the client board/list UI and the server actions; that one stays a
 * server-only sibling. Never re-add a zod import here.
 */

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

// Form validation (zod schemas, parseProjectInput/parseTaskInput, and the
// calendar-date round-trip helpers they use) lives in `project-task-forms.ts`
// — see this file's own top-of-file note for why.
