/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  computeMilestoneProgress,
  computeTimelineBar,
  computeTimelineRange,
  computeTodayMarkerPct,
  filterTasksByMilestone,
  formatUtcCalendarDate,
  pickNextMilestone,
  shiftTaskDatesByDays,
  timelineDragDeltaDays,
  utcMidnight,
} from '../../src/lib/project-milestone-core';

describe('filterTasksByMilestone', () => {
  const tasks = [
    { id: '1', status: 'TODO' as const, milestoneId: 'm1', startAt: null, dueAt: null },
    { id: '2', status: 'DONE' as const, milestoneId: 'm2', startAt: null, dueAt: null },
    { id: '3', status: 'TODO' as const, milestoneId: null, startAt: null, dueAt: null },
  ];

  it('filters to a specific milestone', () => {
    expect(filterTasksByMilestone(tasks, 'm1').map((t) => t.id)).toEqual(['1']);
  });

  it('filters unassigned when milestoneId is null', () => {
    expect(filterTasksByMilestone(tasks, null).map((t) => t.id)).toEqual(['3']);
  });

  it('returns all when milestoneId is undefined', () => {
    expect(filterTasksByMilestone(tasks, undefined)).toHaveLength(3);
  });
});

describe('computeMilestoneProgress / pickNextMilestone', () => {
  const start = '2027-03-01T00:00:00.000Z';
  const milestones = [
    { id: 'm1', name: 'CFP closed', dueAt: '2027-01-01T00:00:00.000Z', status: 'OPEN' as const, sortOrder: 1 },
    { id: 'm2', name: 'Show week', dueAt: '2027-03-01T00:00:00.000Z', status: 'OPEN' as const, sortOrder: 2 },
    { id: 'm3', name: 'Venue locked', dueAt: '2026-12-01T00:00:00.000Z', status: 'DONE' as const, sortOrder: 0 },
  ];
  const tasks = [
    { id: 't1', status: 'DONE' as const, milestoneId: 'm1', startAt: null, dueAt: null },
    { id: 't2', status: 'TODO' as const, milestoneId: 'm1', startAt: null, dueAt: null },
    { id: 't3', status: 'DONE' as const, milestoneId: 'm2', startAt: null, dueAt: null },
  ];

  it('computes percent complete and T-offsets', () => {
    const progress = computeMilestoneProgress(milestones, tasks, start);
    const m1 = progress.find((p) => p.milestoneId === 'm1')!;
    expect(m1.totalTasks).toBe(2);
    expect(m1.doneTasks).toBe(1);
    expect(m1.percentComplete).toBe(50);
    expect(m1.offsetLabel).toBe('T-59');
  });

  it('reports 0% when a milestone has no linked tasks', () => {
    const progress = computeMilestoneProgress(
      [{ id: 'empty', name: 'Empty', dueAt: null, status: 'OPEN' }],
      tasks,
      start
    );
    expect(progress[0].percentComplete).toBe(0);
    expect(progress[0].totalTasks).toBe(0);
  });

  it('picks the next OPEN milestone by due date', () => {
    const next = pickNextMilestone(milestones);
    expect(next?.id).toBe('m1');
  });

  it('returns null when every milestone is DONE', () => {
    expect(
      pickNextMilestone([{ id: 'x', name: 'X', dueAt: null, status: 'DONE' }])
    ).toBeNull();
  });
});

describe('timeline geometry', () => {
  it('utcMidnight strips time-of-day', () => {
    expect(utcMidnight('2027-03-01T15:30:00.000Z').toISOString()).toBe(
      '2027-03-01T00:00:00.000Z'
    );
  });

  it('computeTimelineRange pads dated items', () => {
    const range = computeTimelineRange('2027-03-01T00:00:00.000Z', [
      '2027-03-01T00:00:00.000Z',
      '2027-03-10T00:00:00.000Z',
    ]);
    expect(range.dayCount).toBeGreaterThan(10);
    expect(range.start.getTime()).toBeLessThan(Date.parse('2027-03-01T00:00:00.000Z'));
  });

  it('computeTimelineBar places a multi-day task', () => {
    const range = computeTimelineRange(null, [
      '2027-03-01T00:00:00.000Z',
      '2027-03-10T00:00:00.000Z',
    ]);
    const bar = computeTimelineBar(
      range,
      '2027-03-03T00:00:00.000Z',
      '2027-03-05T00:00:00.000Z'
    );
    expect(bar).not.toBeNull();
    expect(bar!.leftPct).toBeGreaterThan(0);
    expect(bar!.widthPct).toBeGreaterThan(0);
  });

  it('maps a full-track drag to the same day span used by timeline geometry', () => {
    const range = computeTimelineRange(null, [
      '2027-03-01T00:00:00.000Z',
      '2027-03-10T00:00:00.000Z',
    ]);
    expect(timelineDragDeltaDays(range, 800, 800)).toBe(range.dayCount - 1);
    expect(timelineDragDeltaDays(range, 400, 800)).toBe((range.dayCount - 1) / 2);
  });

  it('computeTimelineBar returns null when both ends are missing', () => {
    const range = computeTimelineRange(null, ['2027-03-01T00:00:00.000Z']);
    expect(computeTimelineBar(range, null, null)).toBeNull();
  });

  it('computeTodayMarkerPct is null when today is outside the range', () => {
    const range = computeTimelineRange(null, [
      '2030-01-01T00:00:00.000Z',
      '2030-01-10T00:00:00.000Z',
    ]);
    expect(computeTodayMarkerPct(range, new Date('2020-01-01T00:00:00.000Z'))).toBeNull();
  });

  it('uses the viewer local calendar day for the today marker', () => {
    const range = {
      start: new Date('2027-03-01T00:00:00.000Z'),
      end: new Date('2027-03-03T00:00:00.000Z'),
      dayCount: 3,
    };
    const lateLocalEvening = new Date(2027, 2, 1, 23, 30);
    expect(computeTodayMarkerPct(range, lateLocalEvening)).toBe(0);
  });

  it('formats stored date-only values in UTC', () => {
    expect(formatUtcCalendarDate('2027-03-01T00:00:00.000Z', 'en-US')).toBe(
      '3/1/2027'
    );
  });

  it('shiftTaskDatesByDays preserves duration', () => {
    const shifted = shiftTaskDatesByDays(
      '2027-03-01T00:00:00.000Z',
      '2027-03-05T00:00:00.000Z',
      3
    );
    expect(shifted.startAt).toBe('2027-03-04');
    expect(shifted.dueAt).toBe('2027-03-08');
  });
});
