/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  addOffsetDays,
  anchorUtcMidnight,
  buildAnchoredPlaybookPlan,
  DEFAULT_REANCHOR_POLICY,
  deriveTemplateItemsFromProject,
  eventStartDeltaDays,
  formatTOffset,
  parseProjectTemplateItems,
  reanchorPlanByDeltaDays,
  toUtcDateOnly,
  type AnchoredPlaybookPlan,
  type DerivableProjectMilestone,
  type DerivableProjectTask,
  type ProjectTemplateItem,
} from '../../src/lib/project-template-core';
import {
  DEFAULT_PROJECT_TEMPLATES,
  PLAYBOOK_SINGLE_TRACK_200,
} from '../../src/lib/project-template-defaults';

/**
 * Simulate DB persistence of an anchored plan: give each milestone a row id,
 * point each task at its milestone id, and serialize dates to ISO strings —
 * exactly the shape `deriveTemplateItemsFromProject` receives from the server
 * action. This is the reverse-direction bridge the round-trip tests exercise.
 */
function persistPlanAsProjectRows(plan: AnchoredPlaybookPlan): {
  tasks: DerivableProjectTask[];
  milestones: DerivableProjectMilestone[];
} {
  const milestones: DerivableProjectMilestone[] = plan.milestones.map(
    (m, i) => ({ id: `ms-${i}`, name: m.name })
  );
  const idByName = new Map(milestones.map((m) => [m.name, m.id]));
  const tasks: DerivableProjectTask[] = plan.tasks.map((t) => ({
    title: t.title,
    description: t.description,
    priority: t.priority,
    milestoneId: t.milestone ? idByName.get(t.milestone) ?? null : null,
    startAt: t.startAt.toISOString(),
    dueAt: t.dueAt.toISOString(),
  }));
  return { tasks, milestones };
}

describe('parseProjectTemplateItems', () => {
  it('accepts a valid items array and drops unknown fields', () => {
    const result = parseProjectTemplateItems([
      {
        title: ' Close CFP ',
        dueOffsetDays: -120,
        milestone: ' Program ',
        priority: 'HIGH',
        junk: true,
      },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items).toEqual([
      {
        title: 'Close CFP',
        dueOffsetDays: -120,
        milestone: 'Program',
        priority: 'HIGH',
      },
    ]);
  });

  it('rejects empty / non-array / bad offsets', () => {
    expect(parseProjectTemplateItems([]).ok).toBe(false);
    expect(parseProjectTemplateItems(null).ok).toBe(false);
    expect(
      parseProjectTemplateItems([{ title: 'x', dueOffsetDays: 1.5 }]).ok
    ).toBe(false);
    expect(
      parseProjectTemplateItems([{ title: 'x', dueOffsetDays: -99999 }]).ok
    ).toBe(false);
    expect(
      parseProjectTemplateItems([{ title: '', dueOffsetDays: 0 }]).ok
    ).toBe(false);
  });

  it('rejects invalid priority', () => {
    const r = parseProjectTemplateItems([
      { title: 'x', dueOffsetDays: 0, priority: 'URGENT' },
    ]);
    expect(r.ok).toBe(false);
  });
});

describe('date math + T-offset labels', () => {
  it('parses date-only anchors as UTC midnight', () => {
    const a = anchorUtcMidnight('2026-09-15');
    expect(a).not.toBeNull();
    expect(toUtcDateOnly(a!)).toBe('2026-09-15');
  });

  it('adds offsets including post-event T+', () => {
    const a = anchorUtcMidnight('2026-09-15')!;
    expect(toUtcDateOnly(addOffsetDays(a, -120))).toBe('2026-05-18');
    expect(toUtcDateOnly(addOffsetDays(a, 3))).toBe('2026-09-18');
    expect(toUtcDateOnly(addOffsetDays(a, 0))).toBe('2026-09-15');
  });

  it('formats T-offsets', () => {
    expect(formatTOffset(-120)).toBe('T-120');
    expect(formatTOffset(0)).toBe('T+0');
    expect(formatTOffset(3)).toBe('T+3');
  });

  it('returns null for missing event start', () => {
    expect(buildAnchoredPlaybookPlan([{ title: 'x', dueOffsetDays: 0 }], null)).toBeNull();
    expect(buildAnchoredPlaybookPlan([{ title: 'x', dueOffsetDays: 0 }], '')).toBeNull();
  });
});

describe('buildAnchoredPlaybookPlan', () => {
  it('groups milestones and computes dates from the curated single-track template', () => {
    const plan = buildAnchoredPlaybookPlan(
      PLAYBOOK_SINGLE_TRACK_200.items,
      '2026-09-15'
    );
    expect(plan).not.toBeNull();
    if (!plan) return;
    expect(plan.taskCount).toBe(PLAYBOOK_SINGLE_TRACK_200.items.length);
    expect(plan.milestoneCount).toBeGreaterThan(2);

    const closeCfp = plan.tasks.find((t) => t.title === 'Close CFP');
    expect(closeCfp?.dueOffsetDays).toBe(-120);
    expect(toUtcDateOnly(closeCfp!.dueAt)).toBe('2026-05-18');

    const recap = plan.tasks.find((t) => t.title.includes('recap'));
    expect(recap?.dueOffsetDays).toBe(7);
    expect(toUtcDateOnly(recap!.dueAt)).toBe('2026-09-22');

    // Milestone due = latest task due in the group
    const program = plan.milestones.find((m) => m.name === 'Program');
    expect(program).toBeTruthy();
    expect(program!.taskCount).toBeGreaterThan(1);
  });

  it('default catalogs parse cleanly', () => {
    for (const tpl of DEFAULT_PROJECT_TEMPLATES) {
      const r = parseProjectTemplateItems(tpl.items);
      expect(r.ok).toBe(true);
    }
  });
});

describe('deriveTemplateItemsFromProject (reverse direction, #1443)', () => {
  const START = '2026-09-15';

  it('round-trips the curated catalog: apply → derive reproduces canonical items', () => {
    for (const tpl of DEFAULT_PROJECT_TEMPLATES) {
      const parsed = parseProjectTemplateItems(tpl.items);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      const plan = buildAnchoredPlaybookPlan(parsed.items, START);
      expect(plan).not.toBeNull();
      if (!plan) return;

      const { tasks, milestones } = persistPlanAsProjectRows(plan);
      const derived = deriveTemplateItemsFromProject(tasks, milestones, START);
      expect(derived.ok).toBe(true);
      if (!derived.ok) return;

      // The curated catalog sets an explicit priority on every item and never
      // sets startOffsetDays, which matches the derivation's emission rules.
      expect(derived.items).toEqual(parsed.items);
      expect(derived.includedTasks).toBe(parsed.items.length);
      expect(derived.skippedUndated).toBe(0);
    }
  });

  it('semantic round-trip: re-applying derived items reproduces identical dates', () => {
    const plan1 = buildAnchoredPlaybookPlan(
      PLAYBOOK_SINGLE_TRACK_200.items,
      START
    )!;
    const { tasks, milestones } = persistPlanAsProjectRows(plan1);
    const derived = deriveTemplateItemsFromProject(tasks, milestones, START);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const validated = parseProjectTemplateItems(derived.items);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const plan2 = buildAnchoredPlaybookPlan(validated.items, START)!;
    expect(plan2).not.toBeNull();

    // Same tasks, same anchored dates, same milestone grouping.
    expect(plan2.taskCount).toBe(plan1.taskCount);
    expect(plan2.milestoneCount).toBe(plan1.milestoneCount);
    for (let i = 0; i < plan1.tasks.length; i++) {
      const a = plan1.tasks[i];
      const b = plan2.tasks[i];
      expect(b.title).toBe(a.title);
      expect(b.milestone).toBe(a.milestone);
      expect(b.priority).toBe(a.priority);
      expect(toUtcDateOnly(b.dueAt)).toBe(toUtcDateOnly(a.dueAt));
      expect(toUtcDateOnly(b.startAt)).toBe(toUtcDateOnly(a.startAt));
    }
    expect(plan2.milestones.map((m) => m.name)).toEqual(
      plan1.milestones.map((m) => m.name)
    );
  });

  it('preserves a distinct startOffsetDays (bar start earlier than due)', () => {
    const items: ProjectTemplateItem[] = [
      {
        title: 'Multi-day build-out',
        milestone: 'Ops',
        dueOffsetDays: -10,
        startOffsetDays: -17,
        priority: 'MEDIUM',
      },
    ];
    const plan = buildAnchoredPlaybookPlan(items, START)!;
    const { tasks, milestones } = persistPlanAsProjectRows(plan);
    const derived = deriveTemplateItemsFromProject(tasks, milestones, START);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(derived.items[0]?.startOffsetDays).toBe(-17);
    expect(derived.items[0]?.dueOffsetDays).toBe(-10);
  });

  it('omits startOffsetDays when it equals dueOffsetDays', () => {
    const anchor = anchorUtcMidnight(START)!;
    const tasks: DerivableProjectTask[] = [
      {
        title: 'Same-day task',
        priority: 'HIGH',
        startAt: addOffsetDays(anchor, -5).toISOString(),
        dueAt: addOffsetDays(anchor, -5).toISOString(),
      },
    ];
    const derived = deriveTemplateItemsFromProject(tasks, [], START);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(derived.items[0]).not.toHaveProperty('startOffsetDays');
    expect(derived.items[0]?.dueOffsetDays).toBe(-5);
  });

  it('skips undated tasks and reports the count (default policy)', () => {
    const anchor = anchorUtcMidnight(START)!;
    const tasks: DerivableProjectTask[] = [
      { title: 'Dated', priority: 'MEDIUM', dueAt: addOffsetDays(anchor, -3).toISOString(), startAt: null },
      { title: 'Undated null', priority: 'MEDIUM', dueAt: null, startAt: null },
      { title: 'Undated empty', priority: 'MEDIUM', dueAt: '', startAt: null },
    ];
    const derived = deriveTemplateItemsFromProject(tasks, [], START);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(derived.includedTasks).toBe(1);
    expect(derived.skippedUndated).toBe(2);
    expect(derived.totalTasks).toBe(3);
    expect(derived.items.map((i) => i.title)).toEqual(['Dated']);
  });

  it('blocks when undated tasks exist and policy = block', () => {
    const anchor = anchorUtcMidnight(START)!;
    const tasks: DerivableProjectTask[] = [
      { title: 'Dated', priority: 'MEDIUM', dueAt: addOffsetDays(anchor, -3).toISOString() },
      { title: 'Undated', priority: 'MEDIUM', dueAt: null },
    ];
    const blocked = deriveTemplateItemsFromProject(tasks, [], START, {
      undatedTasks: 'block',
    });
    expect(blocked.ok).toBe(false);
    if (blocked.ok) return;
    expect(blocked.error).toMatch(/no due date/i);
  });

  it('fails closed when the event has no start date', () => {
    const tasks: DerivableProjectTask[] = [
      { title: 'x', priority: 'MEDIUM', dueAt: '2026-09-10' },
    ];
    expect(deriveTemplateItemsFromProject(tasks, [], null).ok).toBe(false);
    expect(deriveTemplateItemsFromProject(tasks, [], '').ok).toBe(false);
  });

  it('fails when no dated task remains to seed a template', () => {
    const tasks: DerivableProjectTask[] = [
      { title: 'Undated', priority: 'MEDIUM', dueAt: null },
    ];
    const r = deriveTemplateItemsFromProject(tasks, [], START);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/no dated tasks/i);
  });

  it('resolves milestone names by id and omits unknown / missing milestones', () => {
    const anchor = anchorUtcMidnight(START)!;
    const milestones: DerivableProjectMilestone[] = [{ id: 'm1', name: 'Program' }];
    const tasks: DerivableProjectTask[] = [
      { title: 'In program', priority: 'HIGH', milestoneId: 'm1', dueAt: addOffsetDays(anchor, -30).toISOString() },
      { title: 'Dangling ref', priority: 'HIGH', milestoneId: 'gone', dueAt: addOffsetDays(anchor, -20).toISOString() },
      { title: 'No milestone', priority: 'HIGH', milestoneId: null, dueAt: addOffsetDays(anchor, -10).toISOString() },
    ];
    const derived = deriveTemplateItemsFromProject(tasks, milestones, START);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(derived.items[0]?.milestone).toBe('Program');
    expect(derived.items[1]).not.toHaveProperty('milestone');
    expect(derived.items[2]).not.toHaveProperty('milestone');
  });

  it('derived items validate through parseProjectTemplateItems', () => {
    const plan = buildAnchoredPlaybookPlan(PLAYBOOK_SINGLE_TRACK_200.items, START)!;
    const { tasks, milestones } = persistPlanAsProjectRows(plan);
    const derived = deriveTemplateItemsFromProject(tasks, milestones, START);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;
    expect(parseProjectTemplateItems(derived.items).ok).toBe(true);
  });
});

describe('re-anchor policy', () => {
  it('defaults to keep_dates (no silent moves)', () => {
    expect(DEFAULT_REANCHOR_POLICY).toBe('keep_dates');
    const items = [
      { status: 'TODO', startAt: '2026-01-01', dueAt: '2026-01-10' },
      { status: 'DONE', startAt: '2026-01-01', dueAt: '2026-01-05' },
    ];
    const kept = reanchorPlanByDeltaDays(items, 7, 'keep_dates');
    expect(kept[0]?.dueAt).toBe('2026-01-10');
  });

  it('shift_incomplete moves open work but not DONE', () => {
    const items = [
      { status: 'TODO', startAt: '2026-01-01', dueAt: '2026-01-10' },
      { status: 'DONE', startAt: '2026-01-01', dueAt: '2026-01-05' },
    ];
    const shifted = reanchorPlanByDeltaDays(items, 7, 'shift_incomplete');
    expect(shifted[0]?.dueAt).toBe('2026-01-17');
    expect(shifted[0]?.startAt).toBe('2026-01-08');
    expect(shifted[1]?.dueAt).toBe('2026-01-05');
  });

  it('computes event start delta in whole days', () => {
    expect(eventStartDeltaDays('2026-09-15', '2026-09-22')).toBe(7);
    expect(eventStartDeltaDays('2026-09-15', '2026-09-10')).toBe(-5);
  });
});
