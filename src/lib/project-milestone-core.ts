/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure Production Hub #971 helpers: milestone progress, filtering, and
 * timeline/Gantt geometry. No Prisma / zod — safe for client + unit tests.
 * T-offset display stays in project-task-core.formatMilestoneOffset.
 */

import {
  formatMilestoneOffset,
  type ProjectMilestoneStatusValue,
  type ProjectTaskStatusValue,
} from './project-task-core';

export type { ProjectMilestoneStatusValue };

export interface MilestoneLike {
  id: string;
  name: string;
  dueAt: string | Date | null;
  status: ProjectMilestoneStatusValue;
  sortOrder?: number;
}

export interface TaskWithMilestoneLike {
  id: string;
  status: ProjectTaskStatusValue;
  milestoneId: string | null;
  startAt: string | Date | null;
  dueAt: string | Date | null;
  title?: string;
}

/** Filter tasks belonging to a milestone (or unassigned when milestoneId is null). */
export function filterTasksByMilestone<T extends TaskWithMilestoneLike>(
  tasks: readonly T[],
  milestoneId: string | null | undefined
): T[] {
  if (milestoneId === undefined) return [...tasks];
  if (milestoneId === null || milestoneId === '') {
    return tasks.filter((t) => !t.milestoneId);
  }
  return tasks.filter((t) => t.milestoneId === milestoneId);
}

export type MilestoneProgress = {
  milestoneId: string;
  name: string;
  status: ProjectMilestoneStatusValue;
  dueAt: string | null;
  offsetLabel: string | null;
  totalTasks: number;
  doneTasks: number;
  /** 0–100 integer percent complete among linked tasks; 0 when none linked. */
  percentComplete: number;
};

/**
 * Summary-strip data for every milestone: T-offset, task counts, % done.
 * Milestones with zero linked tasks report 0% (not 100%) so empty ship
 * states stay visually distinct from completed work.
 */
export function computeMilestoneProgress(
  milestones: readonly MilestoneLike[],
  tasks: readonly TaskWithMilestoneLike[],
  eventStartAt: string | Date | null | undefined
): MilestoneProgress[] {
  const byMilestone = new Map<string, { total: number; done: number }>();
  for (const t of tasks) {
    if (!t.milestoneId) continue;
    const bucket = byMilestone.get(t.milestoneId) ?? { total: 0, done: 0 };
    bucket.total += 1;
    if (t.status === 'DONE') bucket.done += 1;
    byMilestone.set(t.milestoneId, bucket);
  }

  return milestones.map((m) => {
    const counts = byMilestone.get(m.id) ?? { total: 0, done: 0 };
    const percentComplete =
      counts.total === 0 ? 0 : Math.round((counts.done / counts.total) * 100);
    const dueIso =
      m.dueAt == null
        ? null
        : typeof m.dueAt === 'string'
          ? m.dueAt
          : m.dueAt.toISOString();
    return {
      milestoneId: m.id,
      name: m.name,
      status: m.status,
      dueAt: dueIso,
      offsetLabel: formatMilestoneOffset(m.dueAt, eventStartAt),
      totalTasks: counts.total,
      doneTasks: counts.done,
      percentComplete,
    };
  });
}

/** Next OPEN milestone by dueAt (nulls last), then sortOrder, then name. */
export function pickNextMilestone(
  milestones: readonly MilestoneLike[]
): MilestoneLike | null {
  const open = milestones.filter((m) => m.status === 'OPEN');
  if (open.length === 0) return null;
  return [...open].sort((a, b) => {
    const aTime = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY;
    const bTime = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    const aOrder = a.sortOrder ?? 0;
    const bOrder = b.sortOrder ?? 0;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return a.name.localeCompare(b.name);
  })[0] ?? null;
}

// ─── Timeline geometry ─────────────────────────────────────────────────────

const MS_PER_DAY = 86_400_000;

/** Render a stored date-only value without shifting it through the viewer's zone. */
export function formatUtcCalendarDate(
  value: string | Date,
  locale?: string
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(locale, { timeZone: 'UTC' });
}

/** UTC midnight for a date (calendar-day geometry, matches formatMilestoneOffset). */
export function utcMidnight(value: string | Date): Date {
  const d = new Date(value);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export type TimelineRange = {
  start: Date;
  end: Date;
  /** Inclusive day span (at least 1). */
  dayCount: number;
};

/** Convert a horizontal drag into calendar days using the rendered range span. */
export function timelineDragDeltaDays(
  range: TimelineRange,
  deltaPixels: number,
  trackWidth: number
): number {
  if (!Number.isFinite(deltaPixels) || !Number.isFinite(trackWidth) || trackWidth <= 0) {
    return 0;
  }
  const spanDays = Math.max(
    1,
    (range.end.getTime() - range.start.getTime()) / MS_PER_DAY
  );
  return (deltaPixels / trackWidth) * spanDays;
}

/**
 * Compute the visible Gantt window from event start + all task/milestone
 * dates. Pads ±7 days when possible so bars aren't flush against edges.
 * Falls back to a 30-day window around "today" / event start when nothing
 * is dated yet.
 */
export function computeTimelineRange(
  eventStartAt: string | Date | null | undefined,
  datedItems: readonly (string | Date | null | undefined)[],
  now: Date = new Date()
): TimelineRange {
  const times: number[] = [];
  if (eventStartAt) {
    const t = utcMidnight(eventStartAt).getTime();
    if (!Number.isNaN(t)) times.push(t);
  }
  for (const item of datedItems) {
    if (!item) continue;
    const t = utcMidnight(item).getTime();
    if (!Number.isNaN(t)) times.push(t);
  }
  if (times.length === 0) {
    // "Today" is the viewer's local calendar day, represented on the same UTC
    // day axis as stored date-only values. Using now's UTC date would move the
    // marker to tomorrow during evening hours west of UTC.
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    return {
      start: new Date(today),
      end: new Date(today + 29 * MS_PER_DAY),
      dayCount: 30,
    };
  }
  const min = Math.min(...times);
  const max = Math.max(...times);
  const pad = 7 * MS_PER_DAY;
  const start = new Date(min - pad);
  const end = new Date(Math.max(max + pad, min - pad + 13 * MS_PER_DAY));
  const dayCount = Math.max(1, Math.round((end.getTime() - start.getTime()) / MS_PER_DAY) + 1);
  return { start, end, dayCount };
}

export type TimelineBar = {
  /** 0–100 left edge as percent of the range. */
  leftPct: number;
  /** 0–100 width; minimum ~1 day so zero-duration items still render. */
  widthPct: number;
};

/**
 * Place a bar for [startAt, dueAt] inside a range. Missing start defaults to
 * due; missing due defaults to start; both missing → null (caller hides row).
 */
export function computeTimelineBar(
  range: TimelineRange,
  startAt: string | Date | null | undefined,
  dueAt: string | Date | null | undefined
): TimelineBar | null {
  if (!startAt && !dueAt) return null;
  const startMs = utcMidnight(startAt ?? dueAt!).getTime();
  const endMs = utcMidnight(dueAt ?? startAt!).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null;

  const rangeStart = range.start.getTime();
  const rangeSpan = Math.max(MS_PER_DAY, range.end.getTime() - rangeStart);
  const barStart = Math.min(startMs, endMs);
  const barEnd = Math.max(startMs, endMs);
  // At least one day of width so a same-day task is still clickable.
  const barEndInclusive = barEnd + MS_PER_DAY;

  const left = ((barStart - rangeStart) / rangeSpan) * 100;
  const right = ((barEndInclusive - rangeStart) / rangeSpan) * 100;
  const leftPct = Math.max(0, Math.min(100, left));
  const rightPct = Math.max(0, Math.min(100, right));
  const widthPct = Math.max(0.8, rightPct - leftPct);
  return { leftPct, widthPct: Math.min(widthPct, 100 - leftPct) };
}

/** Percent position of "today" within the range (null if outside). */
export function computeTodayMarkerPct(
  range: TimelineRange,
  now: Date = new Date()
): number | null {
  const t = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const start = range.start.getTime();
  const end = range.end.getTime();
  if (t < start || t > end) return null;
  const span = Math.max(MS_PER_DAY, end - start);
  return ((t - start) / span) * 100;
}

/**
 * Snap a drag delta (pixels / total width) back to a new due date while
 * preserving the task's duration in calendar days.
 */
export function shiftTaskDatesByDays(
  startAt: string | Date | null | undefined,
  dueAt: string | Date | null | undefined,
  deltaDays: number
): { startAt: string | null; dueAt: string | null } {
  const shift = Math.round(deltaDays);
  const shiftOne = (value: string | Date | null | undefined): string | null => {
    if (!value) return null;
    const d = utcMidnight(value);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + shift);
    return d.toISOString().slice(0, 10);
  };
  return {
    startAt: shiftOne(startAt),
    dueAt: shiftOne(dueAt),
  };
}
