/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Detect playbook drift only for provenance-tagged generated rows against the stored applied
 * anchor; a null anchor is unknown, untagged or ambiguous names never match, and completed items
 * never move. Produce an explicit shift proposal by UTC calendar day while preserving time of day;
 * no dates change until the organizer opts in.
 */

import { createHash } from 'node:crypto';
import {
  anchorUtcMidnight,
  buildAnchoredPlaybookPlan,
  toUtcDateOnly,
  type ProjectTemplateItem,
} from './project-template-core';

export type ReanchorTaskInput = {
  id: string;
  title: string;
  /** ProjectTaskStatus value; only 'DONE' is terminal for re-anchoring. */
  status: string;
  startAt: Date | null;
  dueAt: Date | null;
  /** Playbook-generated provenance. Untagged rows are unmatched once a stored anchor or tagged row exists. */
  playbookGenerated?: boolean;
};

export type ReanchorMilestoneInput = {
  id: string;
  name: string;
  /** ProjectMilestoneStatus value; 'DONE' is never moved. */
  status: string;
  dueAt: Date | null;
  /** Playbook-generated provenance. Untagged rows are unmatched once a stored anchor or tagged row exists. */
  playbookGenerated?: boolean;
};

export type ReanchorTaskChange = {
  id: string;
  title: string;
  currentStartDay: string | null;
  newStartDay: string;
  currentDueDay: string | null;
  newDueDay: string;
  /** Current timestamps the organizer reviewed (hashed so a same-target edit refuses). */
  currentStartAt: Date | null;
  currentDueAt: Date | null;
  /** Full timestamps to write — expected calendar day with existing time-of-day preserved. */
  newDueAt: Date;
  newStartAt: Date;
};

export type ReanchorMilestoneChange = {
  id: string;
  name: string;
  currentDueDay: string | null;
  newDueDay: string;
  currentDueAt: Date | null;
  newDueAt: Date;
};

export type ReanchorProposal = {
  /** UTC calendar day of the event start this proposal is computed against. */
  eventStartDay: string;
  /** Stored applied-anchor day, or null on legacy Playbook projects. */
  appliedAnchorDay: string | null;
  /**
   * True when the stored applied-anchor is null. This is reported on the
   * proposal (and hashed) so apply cannot silently invent an anchor.
   * Apply still refuses to *write* that anchor on a zero-shift path.
   */
  needsBaseline: boolean;
  /**
   * Already-tagged Playbook rows reviewed for a baseline. Never inferred
   * by title. Hashed so the reviewed set cannot differ from apply.
   */
  baselineTaskIds: string[];
  baselineMilestoneIds: string[];
  /** True when at least one incomplete matched item is off its expected day. */
  drifted: boolean;
  taskChanges: ReanchorTaskChange[];
  milestoneChanges: ReanchorMilestoneChange[];
  /** Completed items that stay put by policy. */
  keptDoneCount: number;
  /** Tasks that could not be safely matched to a template item. */
  keptUnmatchedCount: number;
  /** Matched incomplete items already on their expected day. */
  unchangedCount: number;
};

function dayOf(value: Date | null): string | null {
  if (!value) return null;
  if (Number.isNaN(value.getTime())) return null;
  return toUtcDateOnly(value);
}

function appliedAnchorDayOf(
  value: string | Date | null | undefined
): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const day = value.length >= 10 ? value.slice(0, 10) : value;
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : dayOf(new Date(value));
  }
  return dayOf(value);
}

/**
 * Place `source`'s UTC time-of-day onto `dayMidnight`'s UTC calendar day.
 * Null / invalid source falls back to the midnight instant (Playbook create).
 * Uses setUTCHours so a non-midnight due/start is not reset to 00:00:00.000Z
 * — the same preserve-time policy as {@link reanchorPlanByDeltaDays}.
 */
export function stampTimeOntoUtcDay(
  source: Date | null | undefined,
  dayMidnight: Date
): Date {
  if (!source || Number.isNaN(source.getTime())) {
    return new Date(dayMidnight.getTime());
  }
  const out = new Date(dayMidnight.getTime());
  out.setUTCHours(
    source.getUTCHours(),
    source.getUTCMinutes(),
    source.getUTCSeconds(),
    source.getUTCMilliseconds()
  );
  return out;
}

function isoOrNull(value: Date | null | undefined): string | null {
  if (!value || Number.isNaN(value.getTime())) return null;
  return value.toISOString();
}

/**
 * Client-facing stale-plan message. Lives here (not in playbook-actions.ts)
 * because a `'use server'` module may only export async functions — a
 * `export const` there fails the Turbopack build outright.
 */
export const STALE_REANCHOR_PLAN_ERROR =
  'This re-anchor plan is stale. The event date or task dates changed since preview. Review again.';

export const UNPROVENANCED_REANCHOR_ERROR =
  'This Playbook project has no stored applied-anchor and no Playbook-generated tasks or milestones. Re-anchoring will not guess which rows came from the template.';

/**
 * Index rows by key, omitting any key that appears more than once.
 * Fail closed: a duplicate is never last-wins.
 */
export function uniqueByKey<T>(
  rows: readonly T[],
  keyOf: (row: T) => string
): Map<string, T> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const unique = new Map<string, T>();
  for (const row of rows) {
    const key = keyOf(row);
    if (counts.get(key) === 1) unique.set(key, row);
  }
  return unique;
}

function sortedIds(ids: readonly string[] | undefined): string[] {
  return [...(ids ?? [])].sort((a, b) => a.localeCompare(b));
}

/**
 * Stable SHA-256 of the event/applied anchors, the provenance writes
 * (`baselineTaskIds` / `baselineMilestoneIds` / stored applied-anchor),
 * the current timestamps the organizer reviewed, and the exact timestamps
 * apply will write. Preview and apply must agree; a changed event start,
 * a changed current date, a changed applied-anchor, a changed baseline
 * id set, or a changed write set produces a different hash.
 */
export function hashReanchorProposal(
  proposal: Pick<
    ReanchorProposal,
    | 'eventStartDay'
    | 'appliedAnchorDay'
    | 'needsBaseline'
    | 'baselineTaskIds'
    | 'baselineMilestoneIds'
    | 'taskChanges'
    | 'milestoneChanges'
  >
): string {
  const payload = {
    eventStartDay: proposal.eventStartDay,
    // Stored `playbookAppliedAnchorAt` (day). Changed / cleared / newly
    // introduced must invalidate the reviewed plan.
    playbookAppliedAnchorAt: proposal.appliedAnchorDay,
    appliedAnchorDay: proposal.appliedAnchorDay,
    needsBaseline: proposal.needsBaseline === true,
    baselineTaskIds: sortedIds(proposal.baselineTaskIds),
    baselineMilestoneIds: sortedIds(proposal.baselineMilestoneIds),
    tasks: [...proposal.taskChanges]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((c) => ({
        id: c.id,
        currentStartAt: isoOrNull(c.currentStartAt),
        currentDueAt: isoOrNull(c.currentDueAt),
        newStartAt: c.newStartAt.toISOString(),
        newDueAt: c.newDueAt.toISOString(),
      })),
    milestones: [...proposal.milestoneChanges]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((c) => ({
        id: c.id,
        currentDueAt: isoOrNull(c.currentDueAt),
        newDueAt: c.newDueAt.toISOString(),
      })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Build the explicit re-anchor proposal for a template-generated project.
 * Returns null when the plan cannot be computed (no usable event start,
 * or an unparseable template) — callers must treat that as "no proposal",
 * never as "shift everything".
 */
export function buildReanchorProposal(
  items: readonly ProjectTemplateItem[],
  eventStartAt: string | Date | null | undefined,
  tasks: readonly ReanchorTaskInput[],
  milestones: readonly ReanchorMilestoneInput[],
  appliedAnchorAt?: string | Date | null
): ReanchorProposal | null {
  const plan = buildAnchoredPlaybookPlan(items, eventStartAt);
  if (!plan) return null;
  if (eventStartAt == null || eventStartAt === '') return null;
  const eventAnchor = anchorUtcMidnight(eventStartAt);
  if (!eventAnchor) return null;
  const eventDay = toUtcDateOnly(eventAnchor);

  const appliedAnchorDay = appliedAnchorDayOf(appliedAnchorAt);
  // Null stored anchor is unknown, not "date changed". Tagged rows can
  // still be off the expected day — report that as drift rather than
  // inventing an applied-anchor equal to "today". A stored anchor equal
  // to the current event start means the event date has not moved since
  // generate/shift — template revision must not manufacture drift.
  const needsBaseline = appliedAnchorDay === null;
  const eventDateChanged =
    appliedAnchorDay === null || appliedAnchorDay !== eventDay;

  // Never title-match. A hand-built task whose title happens to match a
  // template item must not receive Playbook provenance.
  const eligibleTasks = tasks.filter((t) => t.playbookGenerated === true);
  const eligibleMilestones = milestones.filter(
    (m) => m.playbookGenerated === true
  );

  // Titles usable for matching: exactly once in the template…
  const titleCounts = new Map<string, number>();
  for (const t of plan.tasks) {
    titleCounts.set(t.title, (titleCounts.get(t.title) ?? 0) + 1);
  }
  // …and exactly once among the eligible (provenance-gated) project tasks.
  const projectTitleCounts = new Map<string, number>();
  for (const t of eligibleTasks) {
    projectTitleCounts.set(t.title, (projectTitleCounts.get(t.title) ?? 0) + 1);
  }
  const expectedByTitle = new Map<
    string,
    { dueAt: Date; startAt: Date; dueDay: string; startDay: string }
  >();
  for (const t of plan.tasks) {
    if (titleCounts.get(t.title) !== 1) continue;
    expectedByTitle.set(t.title, {
      dueAt: t.dueAt,
      startAt: t.startAt,
      dueDay: toUtcDateOnly(t.dueAt),
      startDay: toUtcDateOnly(t.startAt),
    });
  }

  const taskChanges: ReanchorTaskChange[] = [];
  const baselineTaskIds: string[] = [];
  let keptDoneCount = 0;
  let keptUnmatchedCount = 0;
  let unchangedCount = 0;

  for (const task of tasks) {
    if (task.playbookGenerated !== true) {
      keptUnmatchedCount += 1;
      continue;
    }
    const expected =
      projectTitleCounts.get(task.title) === 1
        ? expectedByTitle.get(task.title)
        : undefined;
    if (!expected) {
      keptUnmatchedCount += 1;
      continue;
    }
    if (needsBaseline) {
      baselineTaskIds.push(task.id);
    }
    if (task.status === 'DONE') {
      keptDoneCount += 1;
      continue;
    }
    // Both anchored days must match: a template item whose startOffsetDays
    // differs from dueOffsetDays can leave the start day stale even when
    // the due day is already aligned.
    const startAligned = dayOf(task.startAt) === expected.startDay;
    const dueAligned = dayOf(task.dueAt) === expected.dueDay;
    if (startAligned && dueAligned) {
      unchangedCount += 1;
      continue;
    }
    if (!eventDateChanged) {
      // Event date has not moved since the last generate/shift. Count as
      // unchanged for the banner — do not propose a write.
      unchangedCount += 1;
      continue;
    }
    const newStartAt = stampTimeOntoUtcDay(task.startAt, expected.startAt);
    const newDueAt = stampTimeOntoUtcDay(task.dueAt, expected.dueAt);
    taskChanges.push({
      id: task.id,
      title: task.title,
      currentStartDay: dayOf(task.startAt),
      newStartDay: expected.startDay,
      currentDueDay: dayOf(task.dueAt),
      newDueDay: expected.dueDay,
      currentStartAt: task.startAt,
      currentDueAt: task.dueAt,
      newDueAt,
      newStartAt,
    });
  }

  // Both-sides uniqueness: omit duplicate template names (no last-wins)
  // and refuse to guess when the project side is duplicated.
  const expectedMilestoneByName = uniqueByKey(plan.milestones, (m) => m.name);
  const projectMilestoneNameCounts = new Map<string, number>();
  for (const m of eligibleMilestones) {
    projectMilestoneNameCounts.set(
      m.name,
      (projectMilestoneNameCounts.get(m.name) ?? 0) + 1
    );
  }
  const milestoneChanges: ReanchorMilestoneChange[] = [];
  const baselineMilestoneIds: string[] = [];
  for (const milestone of milestones) {
    if (milestone.playbookGenerated !== true) {
      keptUnmatchedCount += 1;
      continue;
    }
    const expected =
      projectMilestoneNameCounts.get(milestone.name) === 1
        ? expectedMilestoneByName.get(milestone.name)
        : undefined;
    if (!expected) {
      keptUnmatchedCount += 1;
      continue;
    }
    if (needsBaseline) {
      baselineMilestoneIds.push(milestone.id);
    }
    if (milestone.status === 'DONE') {
      keptDoneCount += 1;
      continue;
    }
    const expectedDay = toUtcDateOnly(expected.dueAt);
    if (dayOf(milestone.dueAt) === expectedDay) {
      unchangedCount += 1;
      continue;
    }
    if (!eventDateChanged) {
      unchangedCount += 1;
      continue;
    }
    milestoneChanges.push({
      id: milestone.id,
      name: milestone.name,
      currentDueDay: dayOf(milestone.dueAt),
      newDueDay: expectedDay,
      currentDueAt: milestone.dueAt,
      newDueAt: stampTimeOntoUtcDay(milestone.dueAt, expected.dueAt),
    });
  }

  return {
    eventStartDay: eventDay,
    appliedAnchorDay,
    needsBaseline,
    baselineTaskIds,
    baselineMilestoneIds,
    drifted: taskChanges.length > 0 || milestoneChanges.length > 0,
    taskChanges,
    milestoneChanges,
    keptDoneCount,
    keptUnmatchedCount,
    unchangedCount,
  };
}
