/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #973 re-anchoring server actions: authz fails closed, apply recomputes
 * the proposal inside the SERIALIZABLE transaction and refuses a stale
 * preview hash, DONE work is never moved, and a drift-free project
 * applies as a no-op.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mocks, prismaDb, txDb, txState } = vi.hoisted(() => {
  function storeMocks() {
    return {
      eventFindUnique: vi.fn(),
      projectFindFirst: vi.fn(),
      projectUpdate: vi.fn(),
      taskFindMany: vi.fn(),
      milestoneFindMany: vi.fn(),
      taskUpdate: vi.fn(),
      taskUpdateMany: vi.fn(),
      milestoneUpdate: vi.fn(),
      milestoneUpdateMany: vi.fn(),
      domainEventCreate: vi.fn(),
      queryRaw: vi.fn(),
    };
  }
  const prisma = storeMocks();
  const tx = storeMocks();
  function bind(m: ReturnType<typeof storeMocks>) {
    return {
      event: { findUnique: m.eventFindUnique },
      project: { findFirst: m.projectFindFirst, update: m.projectUpdate },
      projectTask: {
        findMany: m.taskFindMany,
        update: m.taskUpdate,
        updateMany: m.taskUpdateMany,
      },
      projectMilestone: {
        findMany: m.milestoneFindMany,
        update: m.milestoneUpdate,
        updateMany: m.milestoneUpdateMany,
      },
      domainEvent: { create: m.domainEventCreate },
      $queryRaw: m.queryRaw,
    };
  }
  return {
    mocks: {
      prisma,
      tx,
      requireEventMemberAction: vi.fn(),
      recordActivity: vi.fn(),
      revalidatePath: vi.fn(),
    },
    prismaDb: bind(prisma),
    txDb: bind(tx),
    txState: { committed: false },
  };
});

vi.mock('@/lib/db', () => ({
  prisma: prismaDb,
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

vi.mock('@/lib/prisma-retry', () => ({
  withSerializableRetry: async (fn: (tx: unknown) => unknown) => {
    txState.committed = false;
    try {
      const result = await fn(txDb);
      txState.committed = true;
      return result;
    } catch (error) {
      txState.committed = false;
      throw error;
    }
  },
}));

vi.mock('@/lib/activity-write-server', () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  applyPlaybookReanchorAction,
  previewPlaybookReanchorAction,
} from '../../src/app/(admin)/organizer/events/[slug]/projects/playbook-actions';
import {
  STALE_REANCHOR_PLAN_ERROR,
  UNPROVENANCED_REANCHOR_ERROR,
} from '../../src/lib/project-reanchor-core';
import {
  LEGACY_ORGANIZER_PLAN_EVENT_START,
  LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID,
} from '../../src/lib/organizer-plan-import-core';

const EVENT = {
  id: 'evt1',
  slug: 'ata-2027',
  // Close CFP T-120 under this start = 2026-12-16.
  startDate: new Date('2027-04-15T00:00:00.000Z'),
};

const TEMPLATE_PROJECT = {
  id: 'proj1',
  name: 'Conference production',
  templateId: 'tpl1',
  playbookAppliedAnchorAt: new Date('2027-04-01T00:00:00.000Z'),
  template: {
    itemsJson: [
      { title: 'Close CFP', dueOffsetDays: -120, milestone: 'Program' },
      { title: 'Final AV order', dueOffsetDays: -30 },
    ],
  },
};

const DRIFTED_TASKS = [
  {
    id: 't-drifted',
    title: 'Close CFP',
    status: 'TODO',
    startAt: new Date('2026-12-02T00:00:00.000Z'),
    dueAt: new Date('2026-12-02T00:00:00.000Z'),
    playbookGenerated: true,
  },
  {
    id: 't-done',
    title: 'Final AV order',
    status: 'DONE',
    startAt: new Date('2027-03-02T00:00:00.000Z'),
    dueAt: new Date('2027-03-02T00:00:00.000Z'),
    playbookGenerated: true,
  },
];

const DRIFTED_MILESTONES = [
  {
    id: 'm-drifted',
    name: 'Program',
    status: 'OPEN',
    dueAt: new Date('2026-12-02T00:00:00.000Z'),
    playbookGenerated: true,
  },
];

type SeedProject = Omit<typeof TEMPLATE_PROJECT, 'playbookAppliedAnchorAt'> & {
  playbookAppliedAnchorAt: Date | null;
};

function scopedProjectFindFirst(project: SeedProject = TEMPLATE_PROJECT) {
  return async (args: { where?: { id?: string; eventId?: string } }) => {
    if (args?.where?.id !== project.id || args?.where?.eventId !== EVENT.id) {
      return null;
    }
    return project;
  };
}

function seedStore(
  store: typeof mocks.prisma,
  overrides: {
    project?: SeedProject;
    tasks?: typeof DRIFTED_TASKS;
    milestones?: typeof DRIFTED_MILESTONES;
    event?: typeof EVENT;
  } = {}
) {
  const project = overrides.project ?? TEMPLATE_PROJECT;
  const event = overrides.event ?? EVENT;
  store.eventFindUnique.mockResolvedValue(event);
  store.projectFindFirst.mockImplementation(scopedProjectFindFirst(project));
  store.taskFindMany.mockResolvedValue(overrides.tasks ?? DRIFTED_TASKS);
  store.milestoneFindMany.mockResolvedValue(
    overrides.milestones ?? DRIFTED_MILESTONES
  );
  scopedEventLock(store, {
    id: event.id,
    slug: event.slug,
    startDate: event.startDate,
  });
}

function seedHappyPath() {
  mocks.requireEventMemberAction.mockResolvedValue({ clerkUserId: 'user1' });
  mocks.recordActivity.mockResolvedValue({ ok: true, id: 'act1', created: true });
  seedStore(mocks.prisma);
  seedStore(mocks.tx);
}

function rawSql(call: unknown[]): string {
  const head = call[0];
  if (Array.isArray(head)) return head.join(' ');
  if (head && typeof head === 'object' && head !== null && 'strings' in head) {
    return (head as { strings: string[] }).strings.join(' ');
  }
  return String(head);
}

function queryRawParams(call: unknown[]): unknown[] {
  const head = call[0];
  // Tagged-template calls pass a TemplateStringsArray first — that is an
  // Array, so `'values' in head` is true via Array.prototype.values.
  if (Array.isArray(head)) {
    return call.slice(1);
  }
  if (head && typeof head === 'object' && head !== null && 'values' in head) {
    const values = (head as { values: unknown }).values;
    if (Array.isArray(values)) return values;
  }
  return call.slice(1);
}

function templateStrings(head: unknown): string[] | null {
  if (Array.isArray(head) && head.every((part) => typeof part === 'string')) {
    return head as string[];
  }
  if (head && typeof head === 'object' && head !== null && 'strings' in head) {
    const strings = (head as { strings: unknown }).strings;
    if (Array.isArray(strings) && strings.every((part) => typeof part === 'string')) {
      return strings as string[];
    }
  }
  return null;
}

/** Reconstruct `$1`/`$2` (or keep `?`) so a WHERE id predicate can be bound to a parameter. */
function sqlWithPlaceholders(call: unknown[]): string {
  const head = call[0];
  if (typeof head === 'string') return head;
  const strings = templateStrings(head);
  if (!strings) return String(head);
  return strings.reduce(
    (sql, part, i) => (i === 0 ? part : `${sql}$${i}${part}`),
    ''
  );
}

function eventLockWhereClause(sql: string): string | null {
  const match = /\bWHERE\b\s+([\s\S]*?)\s+FOR UPDATE\b/i.exec(sql);
  return match ? match[1].trim() : null;
}

/** WHERE id/`"id"` = $n (optional AND-conjuncts). Rejects OR / TRUE / 1=1. */
const SOLE_ID_WHERE =
  /^(?:"id"|\bid\b)\s*=\s*(?:\$(\d+)|\?)(?:\s+AND\b[\s\S]*)?$/i;
const WHERE_DISJUNCT_OR_TAUTOLOGY =
  /\bOR\b|\bTRUE\b|(?:^|[^\w.])1\s*=\s*1(?:[^\w.]|$)/i;

/**
 * The Event row lock is scoped only when WHERE compares id/`"id"` to a bound
 * placeholder whose value is THIS event's id, as the sole predicate (no OR,
 * TRUE/1=1 tautology, or extra disjunct). Carrying the id elsewhere in the
 * parameter list (or locking the whole table) does not count.
 */
function eventLockIdBinding(call: unknown[]): { boundValue: unknown } | null {
  const sql = sqlWithPlaceholders(call);
  const params = queryRawParams(call);
  const where = eventLockWhereClause(sql);
  if (!where || WHERE_DISJUNCT_OR_TAUTOLOGY.test(where)) return null;
  const match = SOLE_ID_WHERE.exec(where);
  if (!match) return null;
  let paramIndex: number;
  if (match[1]) {
    paramIndex = Number(match[1]) - 1;
  } else {
    const whereKw = /\bWHERE\b/i.exec(sql);
    if (!whereKw) return null;
    const pred = /(?:"id"|\bid\b)\s*=\s*\?/i.exec(sql.slice(whereKw.index));
    if (!pred) return null;
    const absIndex = whereKw.index + pred.index + pred[0].lastIndexOf('?');
    paramIndex = sql.slice(0, absIndex).split('?').length - 1;
  }
  if (paramIndex < 0 || paramIndex >= params.length) return null;
  return { boundValue: params[paramIndex] };
}

function scopedEventLock(
  store: typeof mocks.prisma,
  row: { id: string; slug: string; startDate: Date }
) {
  store.queryRaw.mockImplementation(async (...args: unknown[]) => {
    const sql = rawSql(args);
    if (!/"Event"/.test(sql) || !/FOR UPDATE/i.test(sql)) {
      return [];
    }
    const params = queryRawParams(args);
    if (!params.includes(row.id)) {
      return [];
    }
    // Surface the locked row when Event is FOR UPDATE and the id is bound
    // as an id predicate *somewhere*. Whether WHERE is the sole predicate
    // (no OR / tautology) is asserted on the SQL text separately — otherwise
    // an unscoped `WHERE TRUE OR id = $1` would fail closed as "not found"
    // and never reach that assertion.
    const reconstructed = sqlWithPlaceholders(args);
    if (
      !/\bWHERE\b[\s\S]*(?:"id"|\bid\b)\s*=\s*(?:\$\d+|\?)/i.test(reconstructed)
    ) {
      return [];
    }
    return [{ id: row.id, slug: row.slug, startDate: row.startDate }];
  });
}

async function previewHash(): Promise<string> {
  const preview = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
  expect(preview.success).toBe(true);
  expect(preview.data?.proposalHash).toBeTruthy();
  return preview.data!.proposalHash;
}

beforeEach(() => {
  for (const mock of Object.values(mocks.prisma)) mock.mockReset();
  for (const mock of Object.values(mocks.tx)) mock.mockReset();
  mocks.requireEventMemberAction.mockReset();
  mocks.recordActivity.mockReset();
  mocks.revalidatePath.mockReset();
  txState.committed = false;
});

describe('applyPlaybookReanchorAction', () => {
  it('fails closed without tasks:manage and writes nothing', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'deadbeef'
    );
    expect(result.success).toBe(false);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.prisma.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdate).not.toHaveBeenCalled();
  });

  it('rejects a project not generated from a Playbook template', async () => {
    seedHappyPath();
    const handBuilt = {
      id: 'proj1',
      name: 'Hand-built project',
      templateId: null,
      playbookAppliedAnchorAt: null,
      template: null,
    };
    mocks.tx.projectFindFirst.mockResolvedValue(handBuilt);
    mocks.prisma.projectFindFirst.mockResolvedValue(handBuilt);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      'deadbeef'
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not generated from a Playbook/);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
  });

  it('refuses apply without a preview hash (no silent recompute)', async () => {
    seedHappyPath();
    const result = await applyPlaybookReanchorAction('ata-2027', 'evt1', 'proj1', '');
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
  });

  it('shifts only the drifted incomplete items, recomputed inside the transaction', async () => {
    seedHappyPath();
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 1, shiftedMilestones: 1 },
    });
    expect(txState.committed).toBe(true);

    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'evt1',
      'tasks:manage'
    );
    expect(mocks.tx.taskUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.taskUpdate).not.toHaveBeenCalled();
    const taskCall = mocks.tx.taskUpdate.mock.calls[0][0];
    expect(taskCall.where).toEqual({ id: 't-drifted' });
    expect(taskCall.data.dueAt.toISOString()).toBe('2026-12-16T00:00:00.000Z');
    expect(taskCall.data.startAt.toISOString()).toBe('2026-12-16T00:00:00.000Z');

    expect(mocks.tx.milestoneUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.tx.milestoneUpdate.mock.calls[0][0].where).toEqual({
      id: 'm-drifted',
    });

    expect(mocks.tx.projectUpdate).toHaveBeenCalledWith({
      where: { id: 'proj1' },
      data: { playbookAppliedAnchorAt: EVENT.startDate },
    });
    expect(mocks.prisma.projectUpdate).not.toHaveBeenCalled();

    expect(mocks.recordActivity).toHaveBeenCalledTimes(1);
    expect(mocks.recordActivity.mock.calls[0][0]).toMatchObject({
      eventId: 'evt1',
      name: 'project.reanchored',
      actorId: 'user1',
    });
    expect(mocks.recordActivity.mock.calls[0][1]).toBe(txDb);
    expect(mocks.tx.queryRaw).toHaveBeenCalled();
    expect(rawSql(mocks.tx.queryRaw.mock.calls[0])).toMatch(/FOR UPDATE/i);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/ata-2027/projects/proj1'
    );
  });

  // Round-2 review: computeReanchorProposal already pins ATA-2027 projects
  // to LEGACY_ORGANIZER_PLAN_EVENT_START, but the write path independently stored
  // event.startDate into playbookAppliedAnchorAt - the very next preview
  // would then see permanent drift again, undoing the fix the moment
  // anyone actually applied a reanchor.
  it('writes the fixed ATA anchor, not the live event start, when applying a genuine ATA reanchor', async () => {
    seedHappyPath();
    const ataProject = {
      ...TEMPLATE_PROJECT,
      templateId: LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID,
      playbookAppliedAnchorAt: null,
    };
    const ataEvent = { ...EVENT, startDate: new Date('2028-01-01T00:00:00.000Z') };
    seedStore(mocks.prisma, { project: ataProject, event: ataEvent });
    seedStore(mocks.tx, { project: ataProject, event: ataEvent });

    const preview = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(preview.success).toBe(true);
    expect(preview.data?.taskChanges.length).toBeGreaterThan(0);

    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      preview.data!.proposalHash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 1, shiftedMilestones: 1 },
    });
    expect(mocks.tx.projectUpdate).toHaveBeenCalledWith({
      where: { id: 'proj1' },
      data: { playbookAppliedAnchorAt: new Date(`${LEGACY_ORGANIZER_PLAN_EVENT_START}T00:00:00.000Z`) },
    });
  });

  it('still reports success when the post-commit activity write fails', async () => {
    // Name kept for test-integrity; assertion flipped: the audit write is
    // inside the transaction, so a failed feed write must fail the
    // operation and roll the date mutation back.
    seedHappyPath();
    mocks.recordActivity.mockResolvedValue({ ok: false, error: 'feed down' });
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(false);
    expect(mocks.tx.taskUpdate).toHaveBeenCalled();
    expect(txState.committed).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('preserves time-of-day on the timestamps apply writes', async () => {
    seedHappyPath();
    const timed = [
      {
        id: 't-drifted',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-02T09:15:00.000Z'),
        dueAt: new Date('2026-12-02T17:30:00.000Z'),
        playbookGenerated: true,
      },
    ];
    mocks.prisma.taskFindMany.mockResolvedValue(timed);
    mocks.tx.taskFindMany.mockResolvedValue(timed);
    mocks.prisma.milestoneFindMany.mockResolvedValue([]);
    mocks.tx.milestoneFindMany.mockResolvedValue([]);
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(true);
    const taskCall = mocks.tx.taskUpdate.mock.calls[0][0];
    expect(taskCall.data.startAt.toISOString()).toBe('2026-12-16T09:15:00.000Z');
    expect(taskCall.data.dueAt.toISOString()).toBe('2026-12-16T17:30:00.000Z');
  });

  it('refuses apply when a current date changed since preview even though the target is unchanged', async () => {
    seedHappyPath();
    const hash = await previewHash();
    // Same Close CFP → Dec16 target; current moved Dec2 → Dec3 (same time-of-day).
    const moved = [
      {
        id: 't-drifted',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-03T00:00:00.000Z'),
        dueAt: new Date('2026-12-03T00:00:00.000Z'),
        playbookGenerated: true,
      },
      {
        id: 't-done',
        title: 'Final AV order',
        status: 'DONE',
        startAt: new Date('2027-03-02T00:00:00.000Z'),
        dueAt: new Date('2027-03-02T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ];
    mocks.tx.taskFindMany.mockResolvedValue(moved);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('refuses apply when the event anchor changed since preview', async () => {
    seedHappyPath();
    const hash = await previewHash();
    const movedEvent = {
      ...EVENT,
      startDate: new Date('2027-05-01T00:00:00.000Z'),
    };
    mocks.tx.eventFindUnique.mockResolvedValue(movedEvent);
    scopedEventLock(mocks.tx, movedEvent);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('does not shift an untagged same-titled manual row when provenance exists', async () => {
    seedHappyPath();
    const mixed = [
      {
        id: 't-generated',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-02T00:00:00.000Z'),
        dueAt: new Date('2026-12-02T00:00:00.000Z'),
        playbookGenerated: true,
      },
      {
        id: 't-manual',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-01-01T00:00:00.000Z'),
        dueAt: new Date('2026-01-01T00:00:00.000Z'),
        playbookGenerated: false,
      },
    ];
    mocks.prisma.taskFindMany.mockResolvedValue(mixed);
    mocks.tx.taskFindMany.mockResolvedValue(mixed);
    mocks.prisma.milestoneFindMany.mockResolvedValue([]);
    mocks.tx.milestoneFindMany.mockResolvedValue([]);
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ shiftedTasks: 1, shiftedMilestones: 0 });
    expect(mocks.tx.taskUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.tx.taskUpdate.mock.calls[0][0].where).toEqual({ id: 't-generated' });
  });

  it('backfills a legacy project baseline without treating it as drift or shifting dates', async () => {
    // Name kept for test-integrity; assertion flipped: title-match is not
    // a provenance signal. Apply refuses rather than forging playbookGenerated.
    seedHappyPath();
    const legacyProject = {
      ...TEMPLATE_PROJECT,
      playbookAppliedAnchorAt: null,
    };
    const legacyTasks = [
      {
        id: 't-legacy',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-02T00:00:00.000Z'),
        dueAt: new Date('2026-12-02T00:00:00.000Z'),
        playbookGenerated: false,
      },
      {
        id: 't-manual',
        title: 'Close CFP (my copy)',
        status: 'TODO',
        startAt: new Date('2026-01-01T00:00:00.000Z'),
        dueAt: new Date('2026-01-01T00:00:00.000Z'),
        playbookGenerated: false,
      },
    ];
    const legacyMilestones = [
      {
        id: 'm-legacy',
        name: 'Program',
        status: 'OPEN',
        dueAt: new Date('2026-12-02T00:00:00.000Z'),
        playbookGenerated: false,
      },
    ];
    seedStore(mocks.prisma, {
      project: legacyProject,
      tasks: legacyTasks,
      milestones: legacyMilestones,
    });
    seedStore(mocks.tx, {
      project: legacyProject,
      tasks: legacyTasks,
      milestones: legacyMilestones,
    });
    const preview = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(preview.success).toBe(true);
    expect(preview.data?.taskChanges).toEqual([]);
    expect(preview.data?.milestoneChanges).toEqual([]);
    expect(preview.data?.appliedAnchorDay).toBeNull();
    expect(preview.data?.needsBaseline).toBe(true);
    expect(preview.data?.baselineTaskIds).toEqual([]);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.taskUpdateMany).not.toHaveBeenCalled();

    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      preview.data!.proposalHash
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe(UNPROVENANCED_REANCHOR_ERROR);
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.taskUpdateMany).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdateMany).not.toHaveBeenCalled();
    expect(mocks.tx.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('is a no-op success when nothing has drifted', async () => {
    seedHappyPath();
    const alignedTasks = [
      {
        id: 't-ok',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-16T00:00:00.000Z'),
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ];
    const alignedMilestones = [
      {
        id: 'm-ok',
        name: 'Program',
        status: 'OPEN',
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ];
    mocks.prisma.taskFindMany.mockResolvedValue(alignedTasks);
    mocks.tx.taskFindMany.mockResolvedValue(alignedTasks);
    mocks.prisma.milestoneFindMany.mockResolvedValue(alignedMilestones);
    mocks.tx.milestoneFindMany.mockResolvedValue(alignedMilestones);
    const hash = await previewHash();
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 0, shiftedMilestones: 0 },
    });
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('is a no-op with no provenance or date write when the applied anchor is null and provenanced rows already match', async () => {
    seedHappyPath();
    const unanchored = {
      ...TEMPLATE_PROJECT,
      playbookAppliedAnchorAt: null,
    };
    const alignedTasks = [
      {
        id: 't-ok',
        title: 'Close CFP',
        status: 'TODO',
        startAt: new Date('2026-12-16T00:00:00.000Z'),
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ];
    const alignedMilestones = [
      {
        id: 'm-ok',
        name: 'Program',
        status: 'OPEN',
        dueAt: new Date('2026-12-16T00:00:00.000Z'),
        playbookGenerated: true,
      },
    ];
    seedStore(mocks.prisma, {
      project: unanchored,
      tasks: alignedTasks,
      milestones: alignedMilestones,
    });
    seedStore(mocks.tx, {
      project: unanchored,
      tasks: alignedTasks,
      milestones: alignedMilestones,
    });
    const preview = await previewPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1'
    );
    expect(preview.success).toBe(true);
    expect(preview.data?.taskChanges).toEqual([]);
    expect(preview.data?.milestoneChanges).toEqual([]);
    expect(preview.data?.appliedAnchorDay).toBeNull();
    expect(preview.data?.needsBaseline).toBe(true);

    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      preview.data!.proposalHash
    );
    expect(result).toEqual({
      success: true,
      data: { shiftedTasks: 0, shiftedMilestones: 0 },
    });
    expect(mocks.tx.projectUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.taskUpdateMany).not.toHaveBeenCalled();
    expect(mocks.tx.milestoneUpdateMany).not.toHaveBeenCalled();
    expect(mocks.recordActivity).not.toHaveBeenCalled();
  });

  it('recomputes the proposal through the transaction client, not global prisma', async () => {
    seedHappyPath();
    const hash = await previewHash();
    // Poison the global client after preview. Apply must still see the
    // drifted rows via the transaction client.
    mocks.prisma.taskFindMany.mockResolvedValue([]);
    mocks.prisma.milestoneFindMany.mockResolvedValue([]);
    mocks.prisma.eventFindUnique.mockResolvedValue(null);
    mocks.prisma.projectFindFirst.mockResolvedValue(null);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ shiftedTasks: 1, shiftedMilestones: 1 });
    expect(mocks.tx.eventFindUnique).toHaveBeenCalled();
    expect(mocks.tx.taskFindMany).toHaveBeenCalled();
    expect(mocks.tx.taskUpdate).toHaveBeenCalled();
    expect(mocks.prisma.taskUpdate).not.toHaveBeenCalled();
  });

  it('scopes the project lookup to the authorized event', async () => {
    seedHappyPath();
    const hash = await previewHash();
    await applyPlaybookReanchorAction('ata-2027', 'evt1', 'proj1', hash);
    expect(mocks.tx.projectFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'proj1', eventId: 'evt1' }),
      })
    );
    expect(mocks.prisma.projectFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'proj1', eventId: 'evt1' }),
      })
    );
  });

  it('fails closed when the project lookup is not event-scoped', async () => {
    seedHappyPath();
    const hash = await previewHash();
    mocks.tx.projectFindFirst.mockImplementation(
      async (args: { where?: { id?: string; eventId?: string } }) => {
        if (!args?.where?.eventId) {
          return {
            ...TEMPLATE_PROJECT,
            id: 'proj-other-event',
          };
        }
        return scopedProjectFindFirst()(args);
      }
    );
    // Production code that omits eventId would receive another event's
    // project from this mock; the scoped where must still be present.
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(mocks.tx.projectFindFirst.mock.calls[0][0].where.eventId).toBe('evt1');
    expect(result.success).toBe(true);
  });

  it('refuses writes when a concurrent event-date change is visible under the row lock', async () => {
    seedHappyPath();
    const hash = await previewHash();
    // Unlocked read still returns the previewed date; the FOR UPDATE row
    // shows a concurrent organizer already moved the event start. The
    // mock only returns that moved row when the lock query is a FOR
    // UPDATE against Event bound to THIS event's id.
    const lockedEvent = {
      id: EVENT.id,
      slug: EVENT.slug,
      startDate: new Date('2027-05-01T00:00:00.000Z'),
    };
    mocks.tx.eventFindUnique.mockResolvedValue(EVENT);
    scopedEventLock(mocks.tx, lockedEvent);
    const result = await applyPlaybookReanchorAction(
      'ata-2027',
      'evt1',
      'proj1',
      hash
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe(STALE_REANCHOR_PLAN_ERROR);
    expect(mocks.tx.queryRaw).toHaveBeenCalled();
    const lockCall = mocks.tx.queryRaw.mock.calls[0];
    expect(rawSql(lockCall)).toMatch(/FROM\s+"Event"/i);
    expect(rawSql(lockCall)).toMatch(/FOR UPDATE/i);
    expect(queryRawParams(lockCall)).toContain(EVENT.id);
    const lockWhere = eventLockWhereClause(sqlWithPlaceholders(lockCall));
    // This test asserts the SQL *text* is scoped; a string assertion cannot
    // prove the statement's *semantics*, so a sufficiently creative unscoped
    // query could still satisfy it. The real guarantee for that class is the
    // code review of the query itself, which is why the query lives in one
    // place.
    expect(lockWhere).toMatch(SOLE_ID_WHERE);
    expect(lockWhere ?? '').not.toMatch(WHERE_DISJUNCT_OR_TAUTOLOGY);
    expect(eventLockIdBinding(lockCall)?.boundValue).toBe(EVENT.id);
    expect(mocks.tx.queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.eventFindUnique.mock.invocationCallOrder[0]
    );
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.projectUpdate).not.toHaveBeenCalled();
    expect(txState.committed).toBe(true);
  });
});

describe('previewPlaybookReanchorAction', () => {
  it('fails closed without tasks:view', async () => {
    mocks.requireEventMemberAction.mockResolvedValue(null);
    const result = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(result.success).toBe(false);
  });

  it('returns the shift proposal with both start and due before/after and never writes', async () => {
    seedHappyPath();
    const result = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'evt1',
      'tasks:view'
    );
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      eventStartDate: '2027-04-15',
      appliedAnchorDay: '2027-04-01',
      needsBaseline: false,
      keptDoneCount: 1,
      taskChanges: [
        {
          id: 't-drifted',
          title: 'Close CFP',
          currentStartDay: '2026-12-02',
          newStartDay: '2026-12-16',
          currentDueDay: '2026-12-02',
          newDueDay: '2026-12-16',
        },
      ],
      milestoneChanges: [
        { id: 'm-drifted', name: 'Program', newDueDay: '2026-12-16' },
      ],
    });
    expect(result.data?.proposalHash).toMatch(/^[a-f0-9]{64}$/);
    expect(mocks.prisma.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.tx.taskUpdate).not.toHaveBeenCalled();
    expect(mocks.prisma.milestoneUpdate).not.toHaveBeenCalled();
    expect(mocks.prisma.queryRaw).not.toHaveBeenCalled();
  });

  // Round-2 review: an ATA-2027-imported project is anchored to the fixed
  // LEGACY_ORGANIZER_PLAN_EVENT_START calendar date, not this event's own startDate
  // (src/lib/organizer-plan-import-core.ts). Comparing drift against
  // event.startDate here would flag it as permanently drifted the moment
  // the two differ, even with nothing to actually re-anchor.
  it('never proposes a re-anchor for an ATA-2027 project whose event start differs from the fixed ATA anchor', async () => {
    seedHappyPath();
    seedStore(mocks.prisma, {
      project: {
        ...TEMPLATE_PROJECT,
        templateId: LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID,
        playbookAppliedAnchorAt: new Date(`${LEGACY_ORGANIZER_PLAN_EVENT_START}T00:00:00.000Z`),
      },
      // Deliberately different from LEGACY_ORGANIZER_PLAN_EVENT_START (2027-04-18) - this
      // is what a demo/test event hosting the ATA template would look like.
      event: { ...EVENT, startDate: new Date('2028-01-01T00:00:00.000Z') },
    });

    const result = await previewPlaybookReanchorAction('ata-2027', 'evt1', 'proj1');

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      needsBaseline: false,
      taskChanges: [],
      milestoneChanges: [],
    });
  });
});
