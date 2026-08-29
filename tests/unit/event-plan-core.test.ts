/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  filterOpenPlanTasks,
  ofRecordMarkIsLegal,
  parsePlanSectionsJson,
  validateTaskSupersession,
} from '../../src/lib/event-plan-core';

describe('filterOpenPlanTasks', () => {
  it('hides superseded tasks from open work and keeps them in the full list', () => {
    const tasks = [
      { id: 'a', supersededById: null },
      { id: 'b', supersededById: 'c' },
      { id: 'c', supersededById: null },
    ];
    expect(filterOpenPlanTasks(tasks).map((t) => t.id)).toEqual(['a', 'c']);
    expect(tasks.map((t) => t.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('validateTaskSupersession', () => {
  const tasks = [
    { id: 'old', supersededById: null },
    { id: 'live', supersededById: null },
    { id: 'already', supersededById: 'live' },
  ];

  it('accepts a live successor on the same project', () => {
    expect(
      validateTaskSupersession({
        taskId: 'old',
        successorId: 'live',
        tasks,
      }).ok
    ).toBe(true);
  });

  it('rejects self-supersession, missing tasks, and a superseded successor', () => {
    expect(
      validateTaskSupersession({
        taskId: 'old',
        successorId: 'old',
        tasks,
      }).ok
    ).toBe(false);
    expect(
      validateTaskSupersession({
        taskId: 'old',
        successorId: 'ghost',
        tasks,
      }).ok
    ).toBe(false);
    expect(
      validateTaskSupersession({
        taskId: 'old',
        successorId: 'already',
        tasks,
      }).ok
    ).toBe(false);
  });

  it('rejects superseding with a task that is itself already superseded', () => {
    // 'already' has supersededById: 'live' - trying to make it supersede
    // 'old' would leave 'already' both superseded and superseding, and
    // trying to re-point 'already' at a second successor would create two
    // conflicting supersession edges out of the same task.
    expect(
      validateTaskSupersession({
        taskId: 'already',
        successorId: 'old',
        tasks,
      }).ok
    ).toBe(false);
  });
});

describe('ofRecordMarkIsLegal', () => {
  it('allows marking a plan that belongs to the event (membership only)', () => {
    const plans = [
      { id: 'draft', isOfRecord: false },
      { id: 'live', isOfRecord: true },
    ];
    // Another live of-record row does not make this illegal; uniqueness is
    // the write path's job. This helper only checks the id is in `plans`.
    expect(ofRecordMarkIsLegal(plans, 'draft').ok).toBe(true);
    expect(ofRecordMarkIsLegal(plans, 'live').ok).toBe(true);
    expect(ofRecordMarkIsLegal(plans, 'missing').ok).toBe(false);
  });
});

describe('parsePlanSectionsJson', () => {
  it('accepts ordered titled sections with prose and tables', () => {
    const r = parsePlanSectionsJson([
      {
        sectionNumber: '01',
        title: 'Executive summary',
        prose: 'The theme is Make AI Work for You.',
        tables: [
          {
            headers: ['Dimension', '2026', '2027'],
            rows: [['Scale', '3,400', '4,000']],
          },
        ],
      },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.sections[0]?.title).toBe('Executive summary');
    expect(r.sections[0]?.tables[0]?.rows[0]?.[2]).toBe('4,000');
  });

  it('rejects junk payloads', () => {
    expect(parsePlanSectionsJson({ title: 'x' }).ok).toBe(false);
    expect(
      parsePlanSectionsJson([{ sectionNumber: '', title: 'x' }]).ok
    ).toBe(false);
  });

  it('rejects a table row that exceeds the column cap', () => {
    const tooMany = Array.from({ length: 13 }, (_, i) => `c${i}`);
    const r = parsePlanSectionsJson([
      {
        sectionNumber: '01',
        title: 'Executive summary',
        tables: [{ headers: ['a', 'b'], rows: [tooMany] }],
      },
    ]);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toMatch(/too many columns/);
  });

  it('accepts a table row at the column cap', () => {
    const cols = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const r = parsePlanSectionsJson([
      {
        sectionNumber: '01',
        title: 'Executive summary',
        tables: [{ headers: cols, rows: [cols] }],
      },
    ]);
    expect(r.ok).toBe(true);
  });
});
