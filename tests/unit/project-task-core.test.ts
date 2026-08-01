/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  computeInsertSortOrder,
  deriveBlockedReason,
  deriveTaskCompletedAt,
  filterMyProjectTasks,
  formatMilestoneOffset,
  groupProjectTasksByStatus,
  isEligibleAssignee,
  isProjectTaskStatus,
  nextAppendSortOrder,
  parseProjectInput,
  parseTaskInput,
  rebalanceSortOrders,
  sortProjectTasks,
  type ProjectTaskLike,
} from '../../src/lib/project-task-core';

function task(overrides: Partial<ProjectTaskLike> & { id: string }): ProjectTaskLike {
  return {
    status: 'TODO',
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    assigneeClerkId: null,
    ...overrides,
  };
}

describe('sortProjectTasks / groupProjectTasksByStatus', () => {
  it('sorts by sortOrder ascending, createdAt as tiebreak', () => {
    const tasks = [
      task({ id: 'c', sortOrder: 10, createdAt: '2026-01-03T00:00:00.000Z' }),
      task({ id: 'a', sortOrder: 10, createdAt: '2026-01-01T00:00:00.000Z' }),
      task({ id: 'b', sortOrder: 5 }),
    ];
    expect(sortProjectTasks(tasks).map((t) => t.id)).toEqual(['b', 'a', 'c']);
  });

  it('does not mutate the input array', () => {
    const tasks = [task({ id: 'b', sortOrder: 5 }), task({ id: 'a', sortOrder: 1 })];
    const original = [...tasks];
    sortProjectTasks(tasks);
    expect(tasks).toEqual(original);
  });

  it('groups into every status column, sorted within each, even when empty', () => {
    const tasks = [
      task({ id: '1', status: 'TODO', sortOrder: 20 }),
      task({ id: '2', status: 'TODO', sortOrder: 10 }),
      task({ id: '3', status: 'DONE', sortOrder: 5 }),
    ];
    const grouped = groupProjectTasksByStatus(tasks);
    expect(grouped.TODO.map((t) => t.id)).toEqual(['2', '1']);
    expect(grouped.DONE.map((t) => t.id)).toEqual(['3']);
    expect(grouped.IN_PROGRESS).toEqual([]);
    expect(grouped.BLOCKED).toEqual([]);
  });
});

describe('filterMyProjectTasks', () => {
  const tasks = [
    task({ id: '1', assigneeClerkId: 'user_a' }),
    task({ id: '2', assigneeClerkId: 'user_b' }),
    task({ id: '3', assigneeClerkId: null }),
  ];

  it('returns only tasks assigned to the given clerk user id', () => {
    expect(filterMyProjectTasks(tasks, 'user_a').map((t) => t.id)).toEqual(['1']);
  });

  it('returns an empty array when clerkUserId is null/undefined', () => {
    expect(filterMyProjectTasks(tasks, null)).toEqual([]);
    expect(filterMyProjectTasks(tasks, undefined)).toEqual([]);
  });
});

describe('nextAppendSortOrder / computeInsertSortOrder / rebalanceSortOrders', () => {
  it('appends at the step value for an empty column', () => {
    expect(nextAppendSortOrder([])).toBe(10);
  });

  it('appends 10 past the current max', () => {
    expect(nextAppendSortOrder([10, 30, 20])).toBe(40);
  });

  it('inserts at the start when there is no "before" neighbor', () => {
    expect(computeInsertSortOrder(null, 10)).toEqual({ kind: 'ok', sortOrder: 0 });
  });

  it('inserts at the end when there is no "after" neighbor', () => {
    expect(computeInsertSortOrder(10, null)).toEqual({ kind: 'ok', sortOrder: 20 });
  });

  it('inserts at the step value for an empty column boundary (both null)', () => {
    expect(computeInsertSortOrder(null, null)).toEqual({ kind: 'ok', sortOrder: 10 });
  });

  it('inserts at the midpoint between two neighbors with room', () => {
    expect(computeInsertSortOrder(10, 30)).toEqual({ kind: 'ok', sortOrder: 20 });
  });

  it('signals rebalance when the gap is exhausted (adjacent integers)', () => {
    expect(computeInsertSortOrder(10, 11)).toEqual({ kind: 'rebalance' });
  });

  it('signals rebalance when neighbors are out of order', () => {
    expect(computeInsertSortOrder(30, 10)).toEqual({ kind: 'rebalance' });
  });

  it('rebalances a full column to evenly spaced multiples of 10, preserving order', () => {
    expect(rebalanceSortOrders(['x', 'y', 'z'])).toEqual({ x: 10, y: 20, z: 30 });
  });
});

describe('deriveTaskCompletedAt', () => {
  const now = new Date('2026-02-01T00:00:00.000Z');

  it('sets completedAt to now on a fresh transition into DONE', () => {
    expect(deriveTaskCompletedAt('DONE', 'IN_PROGRESS', null, now)).toEqual(now);
  });

  it('keeps the original completedAt when already DONE (idempotent save)', () => {
    const original = new Date('2026-01-15T00:00:00.000Z');
    expect(deriveTaskCompletedAt('DONE', 'DONE', original, now)).toEqual(original);
  });

  it('sets completedAt to now if already DONE but no prior timestamp exists (defensive)', () => {
    expect(deriveTaskCompletedAt('DONE', 'DONE', null, now)).toEqual(now);
  });

  it('clears completedAt when reopened out of DONE', () => {
    const original = new Date('2026-01-15T00:00:00.000Z');
    expect(deriveTaskCompletedAt('TODO', 'DONE', original, now)).toBeNull();
  });
});

describe('deriveBlockedReason', () => {
  it('keeps a trimmed reason when status is BLOCKED', () => {
    expect(deriveBlockedReason('BLOCKED', '  waiting on venue  ')).toBe('waiting on venue');
  });

  it('turns an empty/whitespace reason into null even while BLOCKED', () => {
    expect(deriveBlockedReason('BLOCKED', '   ')).toBeNull();
    expect(deriveBlockedReason('BLOCKED', null)).toBeNull();
  });

  it('clears the reason whenever status is not BLOCKED', () => {
    expect(deriveBlockedReason('TODO', 'stale reason')).toBeNull();
    expect(deriveBlockedReason('DONE', 'stale reason')).toBeNull();
  });
});

describe('formatMilestoneOffset', () => {
  const start = '2027-03-01T00:00:00.000Z';

  it('formats a milestone before the event start as T-N', () => {
    expect(formatMilestoneOffset('2027-01-01T00:00:00.000Z', start)).toBe('T-59');
  });

  it('formats a milestone after the event start as T+N', () => {
    expect(formatMilestoneOffset('2027-03-10T00:00:00.000Z', start)).toBe('T+9');
  });

  it('formats a milestone on the event start as T-0', () => {
    expect(formatMilestoneOffset(start, start)).toBe('T-0');
  });

  it('returns null when either input is missing or invalid', () => {
    expect(formatMilestoneOffset(null, start)).toBeNull();
    expect(formatMilestoneOffset(start, null)).toBeNull();
    expect(formatMilestoneOffset('not-a-date', start)).toBeNull();
  });

  it('diffs UTC calendar dates, not raw elapsed time — same-day, different time-of-day is T-0', () => {
    // Same UTC calendar date as `start`, but nearly a full day later in
    // time-of-day. A naive elapsed-ms/86400000 rounding could round this up
    // to T+1; comparing UTC date components must not.
    expect(formatMilestoneOffset('2027-03-01T23:59:00.000Z', start)).toBe('T-0');
  });

  it('diffs UTC calendar dates across a day boundary regardless of time-of-day', () => {
    // One calendar day after `start`'s date, at 00:01 — elapsed time is
    // barely over a minute, but the calendar-date diff is a full day.
    expect(formatMilestoneOffset('2027-03-02T00:01:00.000Z', start)).toBe('T+1');
  });
});

describe('isEligibleAssignee', () => {
  it('always allows unassigned (null)', () => {
    expect(isEligibleAssignee([], null)).toBe(true);
    expect(isEligibleAssignee(['user_a'], null)).toBe(true);
  });

  it('allows an assignee present in the active member list', () => {
    expect(isEligibleAssignee(['user_a', 'user_b'], 'user_a')).toBe(true);
  });

  it('rejects an assignee not present in the active member list', () => {
    expect(isEligibleAssignee(['user_a'], 'user_ghost')).toBe(false);
  });
});

describe('isProjectTaskStatus', () => {
  it('accepts every real status', () => {
    for (const s of ['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE']) {
      expect(isProjectTaskStatus(s)).toBe(true);
    }
  });

  it('rejects unknown/empty/nullish values', () => {
    expect(isProjectTaskStatus('DONE ')).toBe(false);
    expect(isProjectTaskStatus('done')).toBe(false);
    expect(isProjectTaskStatus('')).toBe(false);
    expect(isProjectTaskStatus(null)).toBe(false);
    expect(isProjectTaskStatus(undefined)).toBe(false);
  });
});

describe('parseProjectInput', () => {
  it('trims name and normalizes blank optional fields to null', () => {
    const parsed = parseProjectInput({ name: '  Conference Production  ', description: '   ' });
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: 'Conference Production',
        description: null,
        color: null,
        templateId: null,
      },
    });
  });

  it('rejects an empty name', () => {
    const parsed = parseProjectInput({ name: '   ' });
    expect(parsed.ok).toBe(false);
  });

  it('rejects a name over the length cap', () => {
    const parsed = parseProjectInput({ name: 'x'.repeat(161) });
    expect(parsed.ok).toBe(false);
  });
});

describe('parseTaskInput', () => {
  it('applies TODO/MEDIUM defaults when status/priority are omitted', () => {
    const parsed = parseTaskInput({ title: 'Book the venue' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.status).toBe('TODO');
    expect(parsed.value.priority).toBe('MEDIUM');
    expect(parsed.value.assigneeClerkId).toBeNull();
    expect(parsed.value.tags).toEqual([]);
  });

  it('rejects an empty title', () => {
    expect(parseTaskInput({ title: '' }).ok).toBe(false);
  });

  it('rejects an invalid date string for startAt/dueAt', () => {
    expect(parseTaskInput({ title: 'x', dueAt: 'not-a-date' }).ok).toBe(false);
  });

  it('rejects a bare number string that Date() would otherwise parse loosely', () => {
    // new Date("0") parses as Jan 1 2000 — not the intended input shape at
    // all. Only YYYY-MM-DD or a full ISO datetime should be accepted.
    expect(parseTaskInput({ title: 'x', dueAt: '0' }).ok).toBe(false);
  });

  it('rejects a calendar-impossible date instead of letting it roll into the next month', () => {
    // new Date("2027-02-30") silently normalizes to March 2 — reject it
    // outright instead.
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-30' }).ok).toBe(false);
  });

  it('accepts a real leap-day date, rejects the same day in a non-leap year', () => {
    expect(parseTaskInput({ title: 'x', dueAt: '2028-02-29' }).ok).toBe(true);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-29' }).ok).toBe(false);
  });

  it('accepts a genuinely valid two-digit year instead of misreading it as 19xx', () => {
    // A third cross-vendor review round caught that Date.UTC(year, ...)
    // special-cases a two-digit year as 1900+year, so a real "0099" date
    // round-tripped to the WRONG year (1999) and was rejected.
    expect(parseTaskInput({ title: 'x', dueAt: '0099-01-01' }).ok).toBe(true);
    expect(parseTaskInput({ title: 'x', dueAt: '0099-01-01T00:00:00Z' }).ok).toBe(true);
  });

  it('round-trips full ISO datetimes too, not just the date-only form', () => {
    // A second cross-vendor review round found the ISO-datetime branch
    // still accepted these three by only checking `new Date(v)` didn't
    // return NaN, without round-tripping the individual components the
    // same way the date-only branch already did.
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-29T00:00:00Z' }).ok).toBe(false);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-02-30T00:00:00Z' }).ok).toBe(false);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-01-01T24:00:00Z' }).ok).toBe(false);
    expect(parseTaskInput({ title: 'x', dueAt: '2027-01-01T12:30:00Z' }).ok).toBe(true);
  });

  it('rejects an invalid month in a full ISO datetime', () => {
    expect(parseTaskInput({ title: 'x', dueAt: '2027-13-01T00:00:00Z' }).ok).toBe(false);
  });

  it('clears a BLOCKED reason when the parsed status is not BLOCKED', () => {
    const parsed = parseTaskInput({ title: 'x', status: 'TODO', blockedReason: 'stale' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.blockedReason).toBeNull();
  });

  it('keeps a trimmed BLOCKED reason when the parsed status is BLOCKED', () => {
    const parsed = parseTaskInput({
      title: 'x',
      status: 'BLOCKED',
      blockedReason: '  waiting on venue  ',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.blockedReason).toBe('waiting on venue');
  });

  it('parses valid ISO date strings into Date objects', () => {
    const parsed = parseTaskInput({ title: 'x', dueAt: '2027-03-01' });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.dueAt).toBeInstanceOf(Date);
  });
});
