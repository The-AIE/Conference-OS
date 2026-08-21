/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildReanchorProposal,
  hashReanchorProposal,
  stampTimeOntoUtcDay,
  uniqueByKey,
  type ReanchorMilestoneInput,
  type ReanchorProposal,
  type ReanchorTaskInput,
} from '../../src/lib/project-reanchor-core';
import type { ProjectTemplateItem } from '../../src/lib/project-template-core';

const ITEMS: ProjectTemplateItem[] = [
  { title: 'Close CFP', dueOffsetDays: -120, milestone: 'Program' },
  { title: 'Final AV order', dueOffsetDays: -30, milestone: 'Production' },
  { title: 'Recap email', dueOffsetDays: 3 },
];

function utc(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function task(overrides: Partial<ReanchorTaskInput> & { id: string }): ReanchorTaskInput {
  return {
    title: 'Close CFP',
    status: 'TODO',
    startAt: null,
    dueAt: null,
    ...overrides,
  };
}

function milestone(
  overrides: Partial<ReanchorMilestoneInput> & { id: string }
): ReanchorMilestoneInput {
  return {
    name: 'Program',
    status: 'OPEN',
    dueAt: null,
    ...overrides,
  };
}

// Event start 2027-04-15 → Close CFP T-120 = 2026-12-16,
// Final AV order T-30 = 2027-03-16, Recap email T+3 = 2027-04-18.
const EVENT_START = '2027-04-15';
/** Stored applied-anchor from before the move to EVENT_START. */
const APPLIED_ANCHOR = '2027-04-01';

describe('buildReanchorProposal', () => {
  it('returns null when the event has no usable start date (no proposal, never shift)', () => {
    expect(buildReanchorProposal(ITEMS, null, [], [])).toBeNull();
    expect(buildReanchorProposal(ITEMS, 'not-a-date', [], [])).toBeNull();
  });

  it('proposes a shift for an incomplete matched task off its expected day', () => {
    // Anchored to an old event start (2027-04-01): Close CFP was 2026-12-02.
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal).not.toBeNull();
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges).toHaveLength(1);
    expect(proposal!.taskChanges[0]).toMatchObject({
      id: 't1',
      title: 'Close CFP',
      currentStartDay: '2026-12-02',
      newStartDay: '2026-12-16',
      currentDueDay: '2026-12-02',
      newDueDay: '2026-12-16',
    });
    expect(proposal!.taskChanges[0].newDueAt.toISOString()).toBe(
      '2026-12-16T00:00:00.000Z'
    );
    // Close CFP has no startOffsetDays, so the start re-anchors with the due.
    expect(proposal!.taskChanges[0].newStartAt.toISOString()).toBe(
      '2026-12-16T00:00:00.000Z'
    );
  });

  it('reports no drift when matched incomplete tasks already sit on the expected days', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-12-16'),
          startAt: utc('2026-12-16'),
        }),
      ],
      []
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.taskChanges).toHaveLength(0);
    expect(proposal!.unchangedCount).toBe(1);
  });

  it('a deliberate time-of-day tweak on the expected day is not drift', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: new Date('2026-12-16T17:30:00.000Z'),
          startAt: new Date('2026-12-16T09:00:00.000Z'),
        }),
      ],
      []
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.unchangedCount).toBe(1);
  });

  it('an aligned due day with a stale start day is still drift (distinct startOffsetDays)', () => {
    // Kickoff runs T-30 → T-10: due 2027-03-16 wins the milestone date but
    // the start day must re-anchor independently to 2027-03-16 minus 20 days.
    const items: ProjectTemplateItem[] = [
      { title: 'Kickoff window', dueOffsetDays: -10, startOffsetDays: -30 },
    ];
    const proposal = buildReanchorProposal(
      items,
      EVENT_START,
      [
        task({
          id: 't1',
          title: 'Kickoff window',
          playbookGenerated: true,
          dueAt: utc('2027-04-05'), // T-10 already aligned
          startAt: utc('2027-03-01'), // stale — expected T-30 = 2027-03-16
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges[0].newStartAt.toISOString()).toBe(
      '2027-03-16T00:00:00.000Z'
    );
    expect(proposal!.taskChanges[0].newDueAt.toISOString()).toBe(
      '2027-04-05T00:00:00.000Z'
    );
    expect(proposal!.taskChanges[0]).toMatchObject({
      currentStartDay: '2027-03-01',
      newStartDay: '2027-03-16',
      currentDueDay: '2027-04-05',
      newDueDay: '2027-04-05',
    });
  });

  it('an aligned due day with a null start is proposed back onto the template start', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-12-16'),
          startAt: null,
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges[0].newStartAt.toISOString()).toBe(
      '2026-12-16T00:00:00.000Z'
    );
  });

  it('never proposes moving a DONE task, even when it is off its expected day', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          status: 'DONE',
          dueAt: utc('2026-12-02'),
        }),
      ],
      []
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.taskChanges).toHaveLength(0);
    expect(proposal!.keptDoneCount).toBe(1);
  });

  it('keeps retitled / manually added tasks (no template match)', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [task({ id: 't1', title: 'Close the CFP (renamed)', dueAt: utc('2026-12-02') })],
      []
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.keptUnmatchedCount).toBe(1);
  });

  it('refuses to guess when a title is ambiguous in the template', () => {
    const dupItems: ProjectTemplateItem[] = [
      { title: 'Send update', dueOffsetDays: -60 },
      { title: 'Send update', dueOffsetDays: -10 },
    ];
    const proposal = buildReanchorProposal(
      dupItems,
      EVENT_START,
      [
        task({
          id: 't1',
          title: 'Send update',
          playbookGenerated: true,
          dueAt: utc('2026-01-01'),
        }),
      ],
      []
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.keptUnmatchedCount).toBe(1);
  });

  it('refuses to guess when a title is duplicated among the project tasks', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
        }),
        task({
          id: 't2',
          playbookGenerated: true,
          dueAt: utc('2026-12-03'),
        }),
      ],
      []
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.keptUnmatchedCount).toBe(2);
  });

  it('proposes shifting an OPEN milestone and keeps a DONE one', () => {
    // Program milestone due = latest task due in group → Close CFP T-120.
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [],
      [
        milestone({
          id: 'm1',
          name: 'Program',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
        }),
        milestone({
          id: 'm2',
          name: 'Production',
          playbookGenerated: true,
          status: 'DONE',
          dueAt: utc('2027-03-02'),
        }),
      ],
      APPLIED_ANCHOR
    );
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.milestoneChanges).toHaveLength(1);
    expect(proposal!.milestoneChanges[0]).toMatchObject({
      id: 'm1',
      name: 'Program',
      currentDueDay: '2026-12-02',
      newDueDay: '2026-12-16',
    });
    expect(proposal!.keptDoneCount).toBe(1);
  });

  it('refuses to guess when a milestone name is duplicated in the project (bounds the apply write set)', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [],
      [
        milestone({
          id: 'm1',
          name: 'Program',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
        }),
        milestone({
          id: 'm2',
          name: 'Program',
          playbookGenerated: true,
          dueAt: utc('2026-12-03'),
        }),
      ]
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.milestoneChanges).toHaveLength(0);
    expect(proposal!.keptUnmatchedCount).toBe(2);
  });

  it('keeps a milestone whose name is not in the template', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [],
      [milestone({ id: 'm1', name: 'Custom phase', dueAt: utc('2026-01-01') })]
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.keptUnmatchedCount).toBe(1);
  });

  it('a task with a null due date but a template match is proposed onto the expected day', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [task({ id: 't1', playbookGenerated: true, dueAt: null })],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges[0]).toMatchObject({
      currentDueDay: null,
      newDueDay: '2026-12-16',
    });
  });

  it('post-event T+N items re-anchor forward too', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          title: 'Recap email',
          playbookGenerated: true,
          dueAt: utc('2027-04-04'),
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.taskChanges[0]).toMatchObject({
      title: 'Recap email',
      newDueDay: '2027-04-18',
    });
  });

  it('preserves a non-midnight time-of-day instead of resetting to UTC midnight', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: new Date('2026-12-02T17:30:00.000Z'),
          startAt: new Date('2026-12-02T09:15:30.500Z'),
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.taskChanges[0].newDueAt.toISOString()).toBe(
      '2026-12-16T17:30:00.000Z'
    );
    expect(proposal!.taskChanges[0].newStartAt.toISOString()).toBe(
      '2026-12-16T09:15:30.500Z'
    );
  });

  it('does not treat template-revision mismatch as drift when the stored anchor still equals the event start', () => {
    // Offsets in ITEMS say Close CFP is T-120 = 2026-12-16 under EVENT_START,
    // but the row sits on a different day (as if the template was revised).
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-11-01'),
          startAt: utc('2026-11-01'),
        }),
      ],
      [],
      EVENT_START
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.taskChanges).toHaveLength(0);
    expect(proposal!.unchangedCount).toBe(1);
  });

  it('proposes a shift when the stored applied-anchor differs from the current event start', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
      ],
      [],
      '2027-04-01'
    );
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.appliedAnchorDay).toBe('2027-04-01');
    expect(proposal!.eventStartDay).toBe(EVENT_START);
    expect(proposal!.taskChanges).toHaveLength(1);
  });

  it('never matches a manually-added same-titled row once Playbook provenance exists', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't-generated',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
        task({
          id: 't-manual',
          playbookGenerated: false,
          dueAt: utc('2026-01-01'),
          startAt: utc('2026-01-01'),
        }),
      ],
      [],
      '2027-04-01'
    );
    expect(proposal!.taskChanges.map((c) => c.id)).toEqual(['t-generated']);
    expect(proposal!.keptUnmatchedCount).toBe(1);
  });

  it('refuses to guess when a provenance-tagged title is duplicated', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
        }),
        task({
          id: 't2',
          playbookGenerated: true,
          dueAt: utc('2026-12-03'),
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.keptUnmatchedCount).toBe(2);
  });

  it('treats a null stored anchor as an unknown baseline, not as event-date drift', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't-playbook',
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
        task({
          id: 't-manual',
          title: 'Custom reminder',
          dueAt: utc('2026-01-01'),
          startAt: utc('2026-01-01'),
        }),
      ],
      [milestone({ id: 'm1', name: 'Program', dueAt: utc('2026-12-02') })],
      null
    );
    expect(proposal!.needsBaseline).toBe(true);
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.taskChanges).toHaveLength(0);
    expect(proposal!.milestoneChanges).toHaveLength(0);
    // Title match is not a provenance signal — neither row is tagged.
    expect(proposal!.baselineTaskIds).toEqual([]);
    expect(proposal!.baselineMilestoneIds).toEqual([]);
    expect(proposal!.keptUnmatchedCount).toBe(3);
  });

  it('never classifies an untagged title-matched row as Playbook-generated', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't-hand-built',
          title: 'Close CFP',
          playbookGenerated: false,
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
      ],
      [],
      null
    );
    expect(proposal!.needsBaseline).toBe(true);
    expect(proposal!.baselineTaskIds).not.toContain('t-hand-built');
    expect(proposal!.taskChanges.map((c) => c.id)).not.toContain('t-hand-built');
    expect(proposal!.keptUnmatchedCount).toBe(1);
  });

  it('reports real drift on tagged rows even when the stored applied-anchor is null', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't-tagged',
          playbookGenerated: true,
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
      ],
      [],
      null
    );
    expect(proposal!.needsBaseline).toBe(true);
    expect(proposal!.appliedAnchorDay).toBeNull();
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges.map((c) => c.id)).toEqual(['t-tagged']);
    expect(proposal!.baselineTaskIds).toEqual(['t-tagged']);
  });

  it('does not title-match once a stored anchor exists, even if rows are untagged', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({
          id: 't1',
          playbookGenerated: false,
          dueAt: utc('2026-12-02'),
          startAt: utc('2026-12-02'),
        }),
      ],
      [],
      APPLIED_ANCHOR
    );
    expect(proposal!.needsBaseline).toBe(false);
    expect(proposal!.drifted).toBe(false);
    expect(proposal!.taskChanges).toHaveLength(0);
    expect(proposal!.keptUnmatchedCount).toBe(1);
  });
});

describe('stampTimeOntoUtcDay', () => {
  it('copies hours/minutes/seconds onto the target day', () => {
    const stamped = stampTimeOntoUtcDay(
      new Date('2026-03-01T14:45:01.250Z'),
      utc('2026-03-16')
    );
    expect(stamped.toISOString()).toBe('2026-03-16T14:45:01.250Z');
  });

  it('falls back to midnight when the source is null', () => {
    expect(stampTimeOntoUtcDay(null, utc('2026-03-16')).toISOString()).toBe(
      '2026-03-16T00:00:00.000Z'
    );
  });
});

describe('uniqueByKey', () => {
  it('refuses a duplicate template milestone name instead of last-wins', () => {
    const first = {
      name: 'Program',
      dueAt: utc('2026-12-16'),
    };
    const last = {
      name: 'Program',
      dueAt: utc('2027-03-16'),
    };
    const indexed = uniqueByKey([first, last], (m) => m.name);
    expect(indexed.size).toBe(0);
    expect(indexed.get('Program')).toBeUndefined();
  });
});

describe('hashReanchorProposal', () => {
  function proposalForHash(
    overrides: Partial<ReanchorProposal> = {}
  ): ReanchorProposal {
    return {
      eventStartDay: EVENT_START,
      appliedAnchorDay: APPLIED_ANCHOR,
      needsBaseline: false,
      baselineTaskIds: [],
      baselineMilestoneIds: [],
      drifted: false,
      taskChanges: [],
      milestoneChanges: [],
      keptDoneCount: 0,
      keptUnmatchedCount: 0,
      unchangedCount: 0,
      ...overrides,
    };
  }

  it('is stable for the same write set and changes when the event start moves', () => {
    const tasks = [
      task({
        id: 't1',
        playbookGenerated: true,
        dueAt: utc('2026-12-02'),
        startAt: utc('2026-12-02'),
      }),
    ];
    const a = buildReanchorProposal(ITEMS, EVENT_START, tasks, [], APPLIED_ANCHOR)!;
    const b = buildReanchorProposal(ITEMS, EVENT_START, tasks, [], APPLIED_ANCHOR)!;
    expect(hashReanchorProposal(a)).toBe(hashReanchorProposal(b));
    const moved = buildReanchorProposal(ITEMS, '2027-05-01', tasks, [], APPLIED_ANCHOR)!;
    expect(hashReanchorProposal(moved)).not.toBe(hashReanchorProposal(a));
  });

  it('changes when a current timestamp changes even if the target timestamps stay the same', () => {
    const dec2 = [
      task({
        id: 't1',
        playbookGenerated: true,
        dueAt: utc('2026-12-02'),
        startAt: utc('2026-12-02'),
      }),
    ];
    const dec3 = [
      task({
        id: 't1',
        playbookGenerated: true,
        dueAt: utc('2026-12-03'),
        startAt: utc('2026-12-03'),
      }),
    ];
    const fromDec2 = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      dec2,
      [],
      APPLIED_ANCHOR
    )!;
    const fromDec3 = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      dec3,
      [],
      APPLIED_ANCHOR
    )!;
    expect(fromDec2.taskChanges[0].newDueAt.toISOString()).toBe(
      fromDec3.taskChanges[0].newDueAt.toISOString()
    );
    expect(fromDec2.taskChanges[0].newStartAt.toISOString()).toBe(
      fromDec3.taskChanges[0].newStartAt.toISOString()
    );
    expect(hashReanchorProposal(fromDec2)).not.toBe(hashReanchorProposal(fromDec3));
  });

  it('changes when only the applied anchor (playbookAppliedAnchorAt) changes, is cleared, or is newly introduced', () => {
    const base = proposalForHash({ appliedAnchorDay: '2027-04-01' });
    const changed = proposalForHash({ appliedAnchorDay: '2027-04-02' });
    const cleared = proposalForHash({ appliedAnchorDay: null });
    const introduced = proposalForHash({ appliedAnchorDay: '2027-04-15' });
    expect(hashReanchorProposal(changed)).not.toBe(hashReanchorProposal(base));
    expect(hashReanchorProposal(cleared)).not.toBe(hashReanchorProposal(base));
    expect(hashReanchorProposal(introduced)).not.toBe(
      hashReanchorProposal(proposalForHash({ appliedAnchorDay: null }))
    );
  });

  it('changes when only a baseline id set changes', () => {
    const none = proposalForHash({
      needsBaseline: true,
      baselineTaskIds: ['t-a'],
      baselineMilestoneIds: ['m-a'],
    });
    const tasksOnly = proposalForHash({
      needsBaseline: true,
      baselineTaskIds: ['t-b'],
      baselineMilestoneIds: ['m-a'],
    });
    const milestonesOnly = proposalForHash({
      needsBaseline: true,
      baselineTaskIds: ['t-a'],
      baselineMilestoneIds: ['m-b'],
    });
    expect(hashReanchorProposal(tasksOnly)).not.toBe(hashReanchorProposal(none));
    expect(hashReanchorProposal(milestonesOnly)).not.toBe(
      hashReanchorProposal(none)
    );
  });
});
