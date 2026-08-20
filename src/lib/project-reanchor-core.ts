/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Playbook re-anchoring (#973, re-anchoring AC).
 *
 * Pure drift detection + shift planning for projects generated from a
 * ProjectTemplate. No Prisma / zod — safe for server components, actions,
 * and unit tests.
 *
 * ## How drift is detected without a stored anchor
 *
 * The Project row does not persist the event start date it was generated
 * against, so the old anchor is not directly known. Instead of guessing a
 * delta, we re-materialize the template's T-offsets against the event's
 * CURRENT start date ({@link buildAnchoredPlaybookPlan}) and compare the
 * expected calendar day with each matched task's actual due day:
 *
 * - Tasks are matched to template items by exact title, but only titles
 *   that appear exactly once in the template AND exactly once in the
 *   project are eligible — an ambiguous title is never guessed at.
 * - Milestones are matched by name (unique per plan by construction).
 * - `DONE` tasks and milestones are never proposed for a move.
 * - Unmatched or retitled tasks are never proposed for a move.
 * - Comparison is by UTC calendar day, so an organizer's deliberate
 *   time-of-day tweak on the right day does not read as drift.
 *
 * The output is a proposal only. Nothing shifts until the organizer
 * explicitly applies it (see the policy note in project-template-core.ts:
 * default is keep_dates; shifting is an explicit opt-in).
 */

import {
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
};

export type ReanchorMilestoneInput = {
  id: string;
  name: string;
  /** ProjectMilestoneStatus value; 'DONE' is never moved. */
  status: string;
  dueAt: Date | null;
};

export type ReanchorTaskChange = {
  id: string;
  title: string;
  currentDueDay: string | null;
  newDueDay: string;
  /**
   * Start-day movement, surfaced so the confirmation UI can show BOTH
   * writes: apply updates `startAt` as well as `dueAt`, and a task whose
   * due day is already aligned can still be here purely for a stale
   * start day — hiding that from the organizer would conceal a write.
   */
  currentStartDay: string | null;
  newStartDay: string;
  /** Full timestamps to write (UTC midnight, matching Playbook creation). */
  newDueAt: Date;
  newStartAt: Date;
};

export type ReanchorMilestoneChange = {
  id: string;
  name: string;
  currentDueDay: string | null;
  newDueDay: string;
  newDueAt: Date;
};

export type ReanchorProposal = {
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

/**
 * Deterministic fingerprint of a proposal's WRITE SET (which rows get
 * which new timestamps), independent of iteration order. The preview
 * hands this to the client; apply recomputes the proposal inside its
 * transaction and refuses to write when the fingerprint no longer
 * matches — the organizer then re-reviews instead of confirming rows
 * they never saw (the stale-schedule class from #1193/#1217).
 *
 * Pure double-FNV-1a over a canonical sorted string: collision
 * resistance here guards against accidental drift between preview and
 * apply, not an adversary — the apply path re-derives everything
 * server-side regardless, so a forged fingerprint can only cause a
 * refusal, never an unreviewed write.
 */
export function reanchorProposalFingerprint(
  proposal: ReanchorProposal
): string {
  const parts = [
    ...proposal.taskChanges
      .map(
        (c) =>
          `t:${c.id}:${c.newStartAt.toISOString()}:${c.newDueAt.toISOString()}`
      )
      .sort(),
    ...proposal.milestoneChanges
      .map((c) => `m:${c.id}:${c.newDueAt.toISOString()}`)
      .sort(),
  ];
  const canonical = parts.join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x01234567;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ch, 0x0100019d) >>> 0;
  }
  return `v1-${h1.toString(16).padStart(8, '0')}${h2
    .toString(16)
    .padStart(8, '0')}`;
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
  milestones: readonly ReanchorMilestoneInput[]
): ReanchorProposal | null {
  const plan = buildAnchoredPlaybookPlan(items, eventStartAt);
  if (!plan) return null;

  // Titles usable for matching: exactly once in the template…
  const titleCounts = new Map<string, number>();
  for (const t of plan.tasks) {
    titleCounts.set(t.title, (titleCounts.get(t.title) ?? 0) + 1);
  }
  // …and exactly once among the project's tasks.
  const projectTitleCounts = new Map<string, number>();
  for (const t of tasks) {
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
  let keptDoneCount = 0;
  let keptUnmatchedCount = 0;
  let unchangedCount = 0;

  for (const task of tasks) {
    const expected =
      projectTitleCounts.get(task.title) === 1
        ? expectedByTitle.get(task.title)
        : undefined;
    if (!expected) {
      keptUnmatchedCount += 1;
      continue;
    }
    if (task.status === 'DONE') {
      keptDoneCount += 1;
      continue;
    }
    // Both anchored days must match: a template item whose startOffsetDays
    // differs from dueOffsetDays can leave the start day stale even when
    // the due day is already aligned.
    if (
      dayOf(task.dueAt) === expected.dueDay &&
      dayOf(task.startAt) === expected.startDay
    ) {
      unchangedCount += 1;
      continue;
    }
    taskChanges.push({
      id: task.id,
      title: task.title,
      currentDueDay: dayOf(task.dueAt),
      newDueDay: expected.dueDay,
      currentStartDay: dayOf(task.startAt),
      newStartDay: expected.startDay,
      newDueAt: expected.dueAt,
      newStartAt: expected.startAt,
    });
  }

  const expectedMilestoneByName = new Map(
    plan.milestones.map((m) => [m.name, m] as const)
  );
  // Same both-sides-uniqueness rule as tasks: ProjectMilestone has no
  // (projectId, name) unique constraint, so a duplicated name must never
  // be guessed at — and matching every duplicate would also make the
  // apply transaction's write count unbounded. With this guard the
  // proposal is capped by the template item limit on both kinds.
  const projectMilestoneNameCounts = new Map<string, number>();
  for (const m of milestones) {
    projectMilestoneNameCounts.set(
      m.name,
      (projectMilestoneNameCounts.get(m.name) ?? 0) + 1
    );
  }
  const milestoneChanges: ReanchorMilestoneChange[] = [];
  for (const milestone of milestones) {
    const expected =
      projectMilestoneNameCounts.get(milestone.name) === 1
        ? expectedMilestoneByName.get(milestone.name)
        : undefined;
    if (!expected) {
      keptUnmatchedCount += 1;
      continue;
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
    milestoneChanges.push({
      id: milestone.id,
      name: milestone.name,
      currentDueDay: dayOf(milestone.dueAt),
      newDueDay: expectedDay,
      newDueAt: expected.dueAt,
    });
  }

  return {
    drifted: taskChanges.length > 0 || milestoneChanges.length > 0,
    taskChanges,
    milestoneChanges,
    keptDoneCount,
    keptUnmatchedCount,
    unchangedCount,
  };
}
