/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildReanchorProposal,
  reanchorProposalFingerprint,
  type ReanchorMilestoneInput,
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
      [task({ id: 't1', dueAt: utc('2026-12-02'), startAt: utc('2026-12-02') })],
      []
    );
    expect(proposal).not.toBeNull();
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges).toHaveLength(1);
    expect(proposal!.taskChanges[0]).toMatchObject({
      id: 't1',
      title: 'Close CFP',
      currentDueDay: '2026-12-02',
      newDueDay: '2026-12-16',
      // Start movement is part of the change row so the confirmation UI
      // can display BOTH writes (apply updates startAt and dueAt).
      currentStartDay: '2026-12-02',
      newStartDay: '2026-12-16',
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
      [task({ id: 't1', dueAt: utc('2026-12-16'), startAt: utc('2026-12-16') })],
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
          dueAt: utc('2027-04-05'), // T-10 already aligned
          startAt: utc('2027-03-01'), // stale — expected T-30 = 2027-03-16
        }),
      ],
      []
    );
    expect(proposal!.drifted).toBe(true);
    expect(proposal!.taskChanges[0].newStartAt.toISOString()).toBe(
      '2027-03-16T00:00:00.000Z'
    );
    expect(proposal!.taskChanges[0].newDueAt.toISOString()).toBe(
      '2027-04-05T00:00:00.000Z'
    );
  });

  it('an aligned due day with a null start is proposed back onto the template start', () => {
    const proposal = buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [task({ id: 't1', dueAt: utc('2026-12-16'), startAt: null })],
      []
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
      [task({ id: 't1', status: 'DONE', dueAt: utc('2026-12-02') })],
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
      [task({ id: 't1', title: 'Send update', dueAt: utc('2026-01-01') })],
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
        task({ id: 't1', dueAt: utc('2026-12-02') }),
        task({ id: 't2', dueAt: utc('2026-12-03') }),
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
        milestone({ id: 'm1', name: 'Program', dueAt: utc('2026-12-02') }),
        milestone({ id: 'm2', name: 'Production', status: 'DONE', dueAt: utc('2027-03-02') }),
      ]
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
        milestone({ id: 'm1', name: 'Program', dueAt: utc('2026-12-02') }),
        milestone({ id: 'm2', name: 'Program', dueAt: utc('2026-12-03') }),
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
      [task({ id: 't1', dueAt: null })],
      []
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
      [task({ id: 't1', title: 'Recap email', dueAt: utc('2027-04-04') })],
      []
    );
    expect(proposal!.taskChanges[0]).toMatchObject({
      title: 'Recap email',
      newDueDay: '2027-04-18',
    });
  });
});

describe('reanchorProposalFingerprint', () => {
  const drifted = () =>
    buildReanchorProposal(
      ITEMS,
      EVENT_START,
      [
        task({ id: 't1', dueAt: utc('2026-12-02'), startAt: utc('2026-12-02') }),
        task({
          id: 't2',
          title: 'Final AV order',
          dueAt: utc('2027-03-02'),
          startAt: utc('2027-03-02'),
        }),
      ],
      [milestone({ id: 'm1', dueAt: utc('2026-12-02') })]
    )!;

  it('is stable across recomputation of the same write set', () => {
    expect(reanchorProposalFingerprint(drifted())).toBe(
      reanchorProposalFingerprint(drifted())
    );
  });

  it('is independent of change-row ordering', () => {
    const a = drifted();
    const b = drifted();
    b.taskChanges.reverse();
    expect(reanchorProposalFingerprint(b)).toBe(reanchorProposalFingerprint(a));
  });

  it('changes when the write set changes (a row drops out)', () => {
    const a = drifted();
    const b = drifted();
    b.taskChanges.pop();
    expect(reanchorProposalFingerprint(b)).not.toBe(
      reanchorProposalFingerprint(a)
    );
  });

  it('changes when a target timestamp changes', () => {
    const a = drifted();
    const b = drifted();
    b.taskChanges[0] = {
      ...b.taskChanges[0],
      newDueAt: new Date('2026-12-17T00:00:00.000Z'),
    };
    expect(reanchorProposalFingerprint(b)).not.toBe(
      reanchorProposalFingerprint(a)
    );
  });
});
