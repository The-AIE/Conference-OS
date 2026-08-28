/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub Playbook templates (#973).
 *
 * Pure validation + T-offset date math for `ProjectTemplate.itemsJson`.
 * No Prisma / zod — safe for client previews and unit tests.
 *
 * ## Re-anchoring policy (event start date changes)
 *
 * When an event's start date moves after a project was generated from a
 * Playbook, **incomplete** tasks and milestones do **not** silently shift.
 * Absolute `dueAt` / `startAt` values stay put so organizers who already
 * booked vendors against calendar dates are not surprised.
 *
 * Explicit re-anchor is available via {@link reanchorPlanByDeltaDays}: the
 * organizer chooses "shift incomplete items by N days" (typically the
 * delta between old and new event start). Completed (`DONE`) tasks are
 * never moved. See {@link DEFAULT_REANCHOR_POLICY}.
 */

import {
  isProjectTaskPriority,
  type ProjectTaskPriorityValue,
} from './project-task-core';

// ─── itemsJson shape ──────────────────────────────────────────────────────

export type ProjectTemplateItem = {
  title: string;
  description?: string;
  /** Milestone name; tasks sharing a name share one milestone row. */
  milestone?: string;
  /** Days relative to event start (negative = before, e.g. -120 = T-120). */
  dueOffsetDays: number;
  /** Optional bar start offset (timeline). Defaults to dueOffsetDays when omitted. */
  startOffsetDays?: number;
  priority?: ProjectTaskPriorityValue;
  /** #1363 plan section number ("01") when this item was imported from a plan. */
  sectionNumber?: string;
  /** #1363 source row number from an imported organizer plan. */
  sourceNumber?: number;
};

export type ProjectTemplateItemsJson = ProjectTemplateItem[];

/** Raised from 200 in #1363 so the ATA 2027 Playbook (~400 tasks) validates. */
export const MAX_PROJECT_TEMPLATE_ITEMS = 500;
const MAX_ITEMS = MAX_PROJECT_TEMPLATE_ITEMS;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;
const MAX_MILESTONE = 160;
const MAX_SECTION_NUMBER = 8;
const MIN_OFFSET = -3650;
const MAX_OFFSET = 3650;

function isFiniteInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

/**
 * Canonicalizing parser for `ProjectTemplate.itemsJson`.
 * Returns only recognized fields; rejects junk / oversized payloads.
 */
export function parseProjectTemplateItems(
  value: unknown
):
  | { ok: true; items: ProjectTemplateItem[] }
  | { ok: false; error: string } {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'Template items must be an array' };
  }
  if (value.length === 0) {
    return { ok: false, error: 'Template must include at least one task' };
  }
  if (value.length > MAX_ITEMS) {
    return { ok: false, error: `Template cannot exceed ${MAX_ITEMS} tasks` };
  }

  const items: ProjectTemplateItem[] = [];
  for (let i = 0; i < value.length; i++) {
    const raw = value[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Item ${i + 1}: expected an object` };
    }
    const row = raw as Record<string, unknown>;
    const title =
      typeof row.title === 'string' ? row.title.trim() : '';
    if (!title || title.length > MAX_TITLE) {
      return {
        ok: false,
        error: `Item ${i + 1}: title is required (max ${MAX_TITLE} chars)`,
      };
    }
    if (!isFiniteInt(row.dueOffsetDays)) {
      return {
        ok: false,
        error: `Item ${i + 1}: dueOffsetDays must be an integer`,
      };
    }
    if (row.dueOffsetDays < MIN_OFFSET || row.dueOffsetDays > MAX_OFFSET) {
      return {
        ok: false,
        error: `Item ${i + 1}: dueOffsetDays out of range (${MIN_OFFSET}…${MAX_OFFSET})`,
      };
    }

    let startOffsetDays: number | undefined;
    if (row.startOffsetDays !== undefined && row.startOffsetDays !== null) {
      if (!isFiniteInt(row.startOffsetDays)) {
        return {
          ok: false,
          error: `Item ${i + 1}: startOffsetDays must be an integer`,
        };
      }
      if (
        row.startOffsetDays < MIN_OFFSET ||
        row.startOffsetDays > MAX_OFFSET
      ) {
        return {
          ok: false,
          error: `Item ${i + 1}: startOffsetDays out of range`,
        };
      }
      startOffsetDays = row.startOffsetDays;
    }

    let description: string | undefined;
    if (row.description !== undefined && row.description !== null) {
      if (typeof row.description !== 'string') {
        return { ok: false, error: `Item ${i + 1}: description must be a string` };
      }
      const d = row.description.trim();
      if (d.length > MAX_DESCRIPTION) {
        return {
          ok: false,
          error: `Item ${i + 1}: description too long`,
        };
      }
      if (d) description = d;
    }

    let milestone: string | undefined;
    if (row.milestone !== undefined && row.milestone !== null) {
      if (typeof row.milestone !== 'string') {
        return { ok: false, error: `Item ${i + 1}: milestone must be a string` };
      }
      const m = row.milestone.trim();
      if (m.length > MAX_MILESTONE) {
        return { ok: false, error: `Item ${i + 1}: milestone name too long` };
      }
      if (m) milestone = m;
    }

    let priority: ProjectTaskPriorityValue | undefined;
    if (row.priority !== undefined && row.priority !== null) {
      if (typeof row.priority !== 'string') {
        return {
          ok: false,
          error: `Item ${i + 1}: priority must be LOW, MEDIUM, or HIGH`,
        };
      }
      if (!isProjectTaskPriority(row.priority)) {
        return {
          ok: false,
          error: `Item ${i + 1}: priority must be LOW, MEDIUM, or HIGH`,
        };
      }
      priority = row.priority as ProjectTaskPriorityValue;
    }

    let sectionNumber: string | undefined;
    if (row.sectionNumber !== undefined && row.sectionNumber !== null) {
      if (typeof row.sectionNumber !== 'string') {
        return {
          ok: false,
          error: `Item ${i + 1}: sectionNumber must be a string`,
        };
      }
      const sn = row.sectionNumber.trim();
      if (sn.length > MAX_SECTION_NUMBER) {
        return {
          ok: false,
          error: `Item ${i + 1}: sectionNumber too long`,
        };
      }
      if (sn) sectionNumber = sn;
    }

    let sourceNumber: number | undefined;
    if (row.sourceNumber !== undefined && row.sourceNumber !== null) {
      if (!isFiniteInt(row.sourceNumber) || row.sourceNumber < 1) {
        return {
          ok: false,
          error: `Item ${i + 1}: sourceNumber must be a positive integer`,
        };
      }
      sourceNumber = row.sourceNumber;
    }

    items.push({
      title,
      dueOffsetDays: row.dueOffsetDays,
      ...(description ? { description } : {}),
      ...(milestone ? { milestone } : {}),
      ...(startOffsetDays !== undefined ? { startOffsetDays } : {}),
      ...(priority ? { priority } : {}),
      ...(sectionNumber ? { sectionNumber } : {}),
      ...(sourceNumber ? { sourceNumber } : {}),
    });
  }

  return { ok: true, items };
}

// ─── Date math ────────────────────────────────────────────────────────────

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** UTC midnight for a Date or ISO / YYYY-MM-DD string. */
export function anchorUtcMidnight(value: string | Date): Date | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(
      Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate())
    );
  }
  const s = value.trim();
  if (!s) return null;
  // Date-only: treat as UTC calendar day (no local TZ skew).
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (
      dt.getUTCFullYear() !== y ||
      dt.getUTCMonth() !== mo - 1 ||
      dt.getUTCDate() !== d
    ) {
      return null;
    }
    return dt;
  }
  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(
    Date.UTC(
      parsed.getUTCFullYear(),
      parsed.getUTCMonth(),
      parsed.getUTCDate()
    )
  );
}

/** Add whole calendar days to an anchor (UTC). */
export function addOffsetDays(anchor: Date, offsetDays: number): Date {
  const out = new Date(anchor.getTime());
  out.setUTCDate(out.getUTCDate() + offsetDays);
  return out;
}

/** Format as YYYY-MM-DD (UTC). */
export function toUtcDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Human T-offset label: T-120, T+0, T+3. */
export function formatTOffset(offsetDays: number): string {
  if (offsetDays === 0) return 'T+0';
  if (offsetDays > 0) return `T+${offsetDays}`;
  return `T${offsetDays}`;
}

// ─── Anchored plan preview ────────────────────────────────────────────────

export type AnchoredMilestonePlan = {
  name: string;
  /** Max due among tasks in this milestone (phase end). */
  dueAt: Date;
  dueOffsetDays: number;
  sortOrder: number;
  taskCount: number;
};

export type AnchoredTaskPlan = {
  title: string;
  description: string | null;
  milestone: string | null;
  priority: ProjectTaskPriorityValue;
  dueOffsetDays: number;
  startOffsetDays: number;
  dueAt: Date;
  startAt: Date;
  sectionNumber: string | null;
  sourceNumber: number | null;
};

export type AnchoredPlaybookPlan = {
  milestones: AnchoredMilestonePlan[];
  tasks: AnchoredTaskPlan[];
  taskCount: number;
  milestoneCount: number;
};

/**
 * Materialize template items against an event start date.
 * Returns null when the event has no usable start date (caller must block).
 */
export function buildAnchoredPlaybookPlan(
  items: readonly ProjectTemplateItem[],
  eventStartAt: string | Date | null | undefined
): AnchoredPlaybookPlan | null {
  if (eventStartAt == null || eventStartAt === '') return null;
  const anchor = anchorUtcMidnight(eventStartAt);
  if (!anchor) return null;

  const tasks: AnchoredTaskPlan[] = items.map((item) => {
    const startOffset =
      item.startOffsetDays !== undefined
        ? item.startOffsetDays
        : item.dueOffsetDays;
    const dueAt = addOffsetDays(anchor, item.dueOffsetDays);
    const startAt = addOffsetDays(anchor, startOffset);
    return {
      title: item.title,
      description: item.description ?? null,
      milestone: item.milestone ?? null,
      priority: item.priority ?? 'MEDIUM',
      dueOffsetDays: item.dueOffsetDays,
      startOffsetDays: startOffset,
      dueAt,
      startAt,
      sectionNumber: item.sectionNumber ?? null,
      sourceNumber: item.sourceNumber ?? null,
    };
  });

  // Milestone due = latest task due in that group (phase complete by then).
  const milestoneMap = new Map<
    string,
    { dueOffsetDays: number; dueAt: Date; taskCount: number }
  >();
  for (const task of tasks) {
    if (!task.milestone) continue;
    const existing = milestoneMap.get(task.milestone);
    if (!existing || task.dueOffsetDays > existing.dueOffsetDays) {
      milestoneMap.set(task.milestone, {
        dueOffsetDays: task.dueOffsetDays,
        dueAt: task.dueAt,
        taskCount: (existing?.taskCount ?? 0) + 1,
      });
    } else {
      existing.taskCount += 1;
    }
  }

  const milestones: AnchoredMilestonePlan[] = [...milestoneMap.entries()]
    .map(([name, m]) => ({
      name,
      dueAt: m.dueAt,
      dueOffsetDays: m.dueOffsetDays,
      sortOrder: 0,
      taskCount: m.taskCount,
    }))
    .sort((a, b) => {
      if (a.dueOffsetDays !== b.dueOffsetDays) {
        return a.dueOffsetDays - b.dueOffsetDays;
      }
      return a.name.localeCompare(b.name);
    })
    .map((m, idx) => ({ ...m, sortOrder: idx }));

  return {
    milestones,
    tasks,
    taskCount: tasks.length,
    milestoneCount: milestones.length,
  };
}

// ─── Reverse: derive template items from an existing project (#1443) ──────

/**
 * A project task in the shape needed to reverse-engineer a template item.
 * Mirrors the DB row (milestone referenced by id, dates as Date | ISO string).
 */
export type DerivableProjectTask = {
  title: string;
  description?: string | null;
  priority?: ProjectTaskPriorityValue | null;
  /** Milestone row id; resolved to a name via the milestones argument. */
  milestoneId?: string | null;
  startAt?: string | Date | null;
  dueAt?: string | Date | null;
};

/** A project milestone row: only id + name are needed to resolve grouping. */
export type DerivableProjectMilestone = {
  id: string;
  name: string;
};

/**
 * How to treat tasks with no due date. There is no correct guess for a
 * T-offset without a due date, so the choice is explicit:
 *  - `skip`  — omit them from the template and report the count (default);
 *  - `block` — refuse to derive until they are dated.
 */
export type UndatedTaskPolicy = 'skip' | 'block';

export type DeriveTemplateOptions = {
  undatedTasks?: UndatedTaskPolicy;
};

export type DeriveTemplateItemsResult =
  | {
      ok: true;
      items: ProjectTemplateItem[];
      /** Total tasks considered. */
      totalTasks: number;
      /** Tasks turned into template items. */
      includedTasks: number;
      /** Undated tasks skipped (only when policy = 'skip'). */
      skippedUndated: number;
    }
  | { ok: false; error: string };

/**
 * Reverse of {@link buildAnchoredPlaybookPlan}: turn a materialized project's
 * tasks + milestones back into portable `ProjectTemplateItem`s by expressing
 * each task's dates as whole-day T-offsets from the event start.
 *
 * Round-trip property (see unit tests): for any template `items`,
 * `deriveTemplateItemsFromProject(...)` applied to the tasks/milestones that
 * `buildAnchoredPlaybookPlan(items, start)` produces reproduces `items` in
 * their canonical (parsed) form, and re-applying the derived items yields the
 * same anchored dates.
 *
 * Emission rules (chosen so the curated catalog round-trips exactly and so a
 * re-applied template reproduces identical dates):
 *  - `dueOffsetDays`   — always, from `dueAt`.
 *  - `startOffsetDays` — only when it differs from `dueOffsetDays` (apply
 *    defaults start to due, so an equal offset is redundant).
 *  - `priority`        — always (apply defaults to MEDIUM; emitting keeps it
 *    faithful and lossless).
 *  - `description` / `milestone` — only when present / resolvable.
 *
 * Offsets are whole UTC calendar days: any time-of-day on the stored dates is
 * normalized to the calendar day, matching the anchored-plan convention.
 *
 * Returns `{ ok: false }` (never throws) when the event has no usable start
 * date, when `undatedTasks: 'block'` and undated tasks exist, or when no dated
 * task remains to seed a template.
 */
export function deriveTemplateItemsFromProject(
  tasks: readonly DerivableProjectTask[],
  milestones: readonly DerivableProjectMilestone[],
  eventStartAt: string | Date | null | undefined,
  options: DeriveTemplateOptions = {}
): DeriveTemplateItemsResult {
  if (eventStartAt == null || eventStartAt === '') {
    return {
      ok: false,
      error:
        'This event has no start date. Set the event start date before saving a project as a Playbook template so T-offsets can be computed.',
    };
  }
  const anchor = anchorUtcMidnight(eventStartAt);
  if (!anchor) {
    return {
      ok: false,
      error: 'Could not read the event start date. Check that it is valid.',
    };
  }

  const policy: UndatedTaskPolicy = options.undatedTasks ?? 'skip';

  const nameByMilestoneId = new Map<string, string>();
  for (const m of milestones) {
    if (m && typeof m.id === 'string') {
      const name = typeof m.name === 'string' ? m.name.trim() : '';
      if (name) nameByMilestoneId.set(m.id, name);
    }
  }

  const offsetFrom = (value: string | Date): number | null => {
    const d = anchorUtcMidnight(value);
    if (!d) return null;
    return Math.round((d.getTime() - anchor.getTime()) / MS_PER_DAY);
  };

  const items: ProjectTemplateItem[] = [];
  let skippedUndated = 0;
  const totalTasks = tasks.length;

  for (const task of tasks) {
    const title = typeof task.title === 'string' ? task.title.trim() : '';
    if (!title) {
      // A task with no title cannot seed a template item; treat like undated.
      skippedUndated += 1;
      continue;
    }

    if (task.dueAt == null || task.dueAt === '') {
      skippedUndated += 1;
      continue;
    }
    const dueOffsetDays = offsetFrom(task.dueAt);
    if (dueOffsetDays === null) {
      skippedUndated += 1;
      continue;
    }

    let startOffsetDays: number | undefined;
    if (task.startAt != null && task.startAt !== '') {
      const start = offsetFrom(task.startAt);
      if (start !== null && start !== dueOffsetDays) {
        startOffsetDays = start;
      }
    }

    const milestoneName =
      task.milestoneId != null
        ? nameByMilestoneId.get(task.milestoneId)
        : undefined;

    const description =
      typeof task.description === 'string' && task.description.trim()
        ? task.description.trim()
        : undefined;

    const priority: ProjectTaskPriorityValue =
      task.priority && isProjectTaskPriority(task.priority)
        ? task.priority
        : 'MEDIUM';

    items.push({
      title,
      dueOffsetDays,
      ...(description ? { description } : {}),
      ...(milestoneName ? { milestone: milestoneName } : {}),
      ...(startOffsetDays !== undefined ? { startOffsetDays } : {}),
      priority,
    });
  }

  if (policy === 'block' && skippedUndated > 0) {
    return {
      ok: false,
      error: `${skippedUndated} task${
        skippedUndated === 1 ? ' has' : 's have'
      } no due date. Give every task a due date, or save while skipping the undated ones.`,
    };
  }

  if (items.length === 0) {
    return {
      ok: false,
      error:
        'This project has no dated tasks to save as a template. Add a due date to at least one task first.',
    };
  }

  return {
    ok: true,
    items,
    totalTasks,
    includedTasks: items.length,
    skippedUndated,
  };
}

// ─── Re-anchor policy ─────────────────────────────────────────────────────

/**
 * Default when the event date changes: keep absolute dates on incomplete
 * work (no silent moves). Organizers opt into a shift explicitly.
 */
export const DEFAULT_REANCHOR_POLICY = 'keep_dates' as const;

export type ReanchorPolicy = 'keep_dates' | 'shift_incomplete';

export type ReanchorableItem = {
  status: string;
  startAt: string | Date | null;
  dueAt: string | Date | null;
};

/**
 * Pure re-anchor of incomplete items by a calendar-day delta.
 * DONE items are left unchanged.
 */
export function reanchorPlanByDeltaDays<T extends ReanchorableItem>(
  items: readonly T[],
  deltaDays: number,
  policy: ReanchorPolicy = DEFAULT_REANCHOR_POLICY
): T[] {
  if (policy === 'keep_dates' || deltaDays === 0) {
    return items.map((item) => ({ ...item }));
  }
  const shift = Math.round(deltaDays);
  return items.map((item) => {
    if (item.status === 'DONE') return { ...item };
    const shiftOne = (
      value: string | Date | null
    ): string | Date | null => {
      if (value == null) return null;
      // Date values: shift calendar day while preserving time-of-day.
      // addOffsetDays uses setUTCDate, so hours/minutes/seconds survive.
      if (typeof value !== 'string') {
        if (Number.isNaN(value.getTime())) return value;
        return addOffsetDays(value, shift);
      }
      // Date-only strings have no time-of-day to preserve.
      const d = anchorUtcMidnight(value);
      if (!d) return value;
      return toUtcDateOnly(addOffsetDays(d, shift));
    };
    return {
      ...item,
      startAt: shiftOne(item.startAt),
      dueAt: shiftOne(item.dueAt),
    };
  });
}

/**
 * Delta in whole UTC calendar days from old event start → new event start.
 * Positive means the event moved later.
 */
export function eventStartDeltaDays(
  oldStart: string | Date,
  newStart: string | Date
): number | null {
  const a = anchorUtcMidnight(oldStart);
  const b = anchorUtcMidnight(newStart);
  if (!a || !b) return null;
  return Math.round((b.getTime() - a.getTime()) / MS_PER_DAY);
}
