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
  eventStartDeltaDays,
  formatTOffset,
  parseProjectTemplateItems,
  reanchorPlanByDeltaDays,
  toUtcDateOnly,
} from '../../src/lib/project-template-core';
import {
  DEFAULT_PROJECT_TEMPLATES,
  PLAYBOOK_SINGLE_TRACK_200,
} from '../../src/lib/project-template-defaults';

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
