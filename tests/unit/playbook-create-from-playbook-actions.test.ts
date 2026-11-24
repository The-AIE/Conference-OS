/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1642 playbook import fail-closed: declared-but-invalid plan
 * sections/figures abort before any row is written; a template with no
 * plan content still creates the project.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mocks, prismaDb, txDb, txState } = vi.hoisted(() => {
  function storeMocks() {
    return {
      eventFindUnique: vi.fn(),
      eventPlanFindUnique: vi.fn(),
      templateFindUnique: vi.fn(),
      projectCreate: vi.fn(),
      eventPlanCount: vi.fn(),
      milestoneCreate: vi.fn(),
      taskCreate: vi.fn(),
    };
  }
  const prisma = storeMocks();
  const tx = storeMocks();
  function bindPrisma(m: ReturnType<typeof storeMocks>) {
    return {
      event: { findUnique: m.eventFindUnique },
      eventPlan: { findUnique: m.eventPlanFindUnique },
      projectTemplate: { findUnique: m.templateFindUnique },
    };
  }
  function bindTx(m: ReturnType<typeof storeMocks>) {
    return {
      project: { create: m.projectCreate },
      eventPlan: { count: m.eventPlanCount },
      projectMilestone: { create: m.milestoneCreate },
      projectTask: { create: m.taskCreate },
    };
  }
  return {
    mocks: {
      prisma,
      tx,
      requireEventMemberAction: vi.fn(),
      recordActivity: vi.fn(),
      revalidatePath: vi.fn(),
      loadLiveFigureSnapshot: vi.fn(),
      materializeEventPlan: vi.fn(),
    },
    prismaDb: bindPrisma(prisma),
    txDb: bindTx(tx),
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

vi.mock('@/lib/event-plan-server', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as Record<string, unknown>),
    loadLiveFigureSnapshot: mocks.loadLiveFigureSnapshot,
    materializeEventPlan: mocks.materializeEventPlan,
  };
});

import { createProjectFromPlaybookAction } from '../../src/app/(admin)/organizer/events/[slug]/projects/playbook-actions';
import {
  parseCuratedPlaybookCatalog,
  parsePlaybookFigures,
} from '../../src/lib/project-template-defaults';
import {
  SAMPLE_PLAYBOOK_ID,
  SAMPLE_PLAYBOOK_SOURCE_KEY,
} from '../../src/lib/sample-playbook';
import { LEGACY_ORGANIZER_PLAN_SOURCE_KEY } from '../../src/lib/organizer-plan-import-core';

const EVENT = {
  id: 'evt1',
  slug: 'ata-2027',
  name: 'All Things AI 2027',
  startDate: new Date('2027-04-18T00:00:00.000Z'),
};

const PLAIN_ITEMS = [
  { title: 'Lock venue', dueOffsetDays: -180, milestone: 'Venue', priority: 'HIGH' },
];

const VALID_SECTION = {
  sectionNumber: '01',
  title: 'Executive summary',
  prose: 'The theme is Make AI Work for You.',
  tables: [],
};

const VALID_FIGURE = {
  key: 'event_capacity',
  label: 'Event.totalCapacity',
  binding: { kind: 'event_capacity' },
  sectionNumbers: ['01'],
};

function plainTemplate(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tpl-plain',
    name: 'Single-track conference',
    description: 'A basic playbook',
    itemsJson: PLAIN_ITEMS,
    sectionsJson: null,
    figuresJson: null,
    ...overrides,
  };
}

function seedHappyPath(template: ReturnType<typeof plainTemplate> = plainTemplate()) {
  mocks.requireEventMemberAction.mockResolvedValue({ clerkUserId: 'user1' });
  mocks.recordActivity.mockResolvedValue({ ok: true, id: 'act1', created: true });
  mocks.prisma.eventFindUnique.mockResolvedValue(EVENT);
  mocks.prisma.templateFindUnique.mockResolvedValue(template);
  mocks.prisma.eventPlanFindUnique.mockResolvedValue(null);
  mocks.tx.projectCreate.mockResolvedValue({ id: 'proj-new' });
  mocks.tx.eventPlanCount.mockResolvedValue(0);
  mocks.tx.milestoneCreate.mockImplementation(
    async (args: { data: { name: string } }) => ({
      id: `ms-${args.data.name}`,
      name: args.data.name,
    })
  );
  mocks.tx.taskCreate.mockResolvedValue({ id: 'task-1', sourceNumber: null });
  mocks.loadLiveFigureSnapshot.mockResolvedValue({
    event: { id: EVENT.id, totalCapacity: null },
    rooms: [],
    ticketTypes: [],
  });
  mocks.materializeEventPlan.mockResolvedValue({
    planId: 'plan1',
    sectionIdByNumber: new Map([['01', 'sec1']]),
  });
}

beforeEach(() => {
  for (const mock of Object.values(mocks.prisma)) mock.mockReset();
  for (const mock of Object.values(mocks.tx)) mock.mockReset();
  mocks.requireEventMemberAction.mockReset();
  mocks.recordActivity.mockReset();
  mocks.revalidatePath.mockReset();
  mocks.loadLiveFigureSnapshot.mockReset();
  mocks.materializeEventPlan.mockReset();
  txState.committed = false;
});

describe('createProjectFromPlaybookAction fail-closed plan import', () => {
  it('creates a project when the template declares no plan content', async () => {
    seedHappyPath();
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'tpl-plain',
    });
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe('proj-new');
    expect(txState.committed).toBe(true);
    expect(mocks.tx.projectCreate).toHaveBeenCalledTimes(1);
    expect(mocks.materializeEventPlan).not.toHaveBeenCalled();
    expect(mocks.tx.taskCreate).toHaveBeenCalled();
  });

  it('creates a project and materializes the plan when sections/figures parse', async () => {
    seedHappyPath(
      plainTemplate({
        sectionsJson: [VALID_SECTION],
        figuresJson: [VALID_FIGURE],
      })
    );
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'tpl-plain',
    });
    expect(result.success).toBe(true);
    expect(txState.committed).toBe(true);
    expect(mocks.tx.projectCreate).toHaveBeenCalledTimes(1);
    expect(mocks.materializeEventPlan).toHaveBeenCalledTimes(1);
    expect(mocks.materializeEventPlan.mock.calls[0][0].sections).toHaveLength(1);
    expect(mocks.materializeEventPlan.mock.calls[0][0].figures).toHaveLength(1);
  });

  it('persists nothing when declared sectionsJson fails to parse', async () => {
    seedHappyPath(plainTemplate({ sectionsJson: { title: 'not-an-array' } }));
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'tpl-plain',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/sections are invalid/i);
    expect(mocks.tx.projectCreate).not.toHaveBeenCalled();
    expect(mocks.materializeEventPlan).not.toHaveBeenCalled();
    expect(txState.committed).toBe(false);
  });

  it('persists nothing when a declared section payload is invalid', async () => {
    seedHappyPath(
      plainTemplate({
        sectionsJson: [{ sectionNumber: '', title: 'Missing number' }],
      })
    );
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'tpl-plain',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/sections are invalid/i);
    expect(mocks.tx.projectCreate).not.toHaveBeenCalled();
    expect(txState.committed).toBe(false);
  });

  it('persists nothing when declared figuresJson fails to parse', async () => {
    seedHappyPath(
      plainTemplate({
        sectionsJson: [VALID_SECTION],
        figuresJson: [
          { key: 'bad', label: 'Bad', binding: { kind: 'not-a-kind' } },
        ],
      })
    );
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'tpl-plain',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/figures are invalid/i);
    expect(mocks.tx.projectCreate).not.toHaveBeenCalled();
    expect(mocks.materializeEventPlan).not.toHaveBeenCalled();
    expect(txState.committed).toBe(false);
  });
});

describe('createProjectFromPlaybookAction curated plan of record', () => {
  function sampleTemplate() {
    return plainTemplate({
      id: SAMPLE_PLAYBOOK_ID,
      name: 'Sample plan of record',
      sectionsJson: [VALID_SECTION],
      figuresJson: [VALID_FIGURE],
    });
  }

  it('records the sample plan under its source key', async () => {
    seedHappyPath(sampleTemplate());
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: SAMPLE_PLAYBOOK_ID,
    });
    expect(result.success).toBe(true);
    expect(mocks.prisma.eventPlanFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId_sourceKey: {
            eventId: 'evt1',
            sourceKey: SAMPLE_PLAYBOOK_SOURCE_KEY,
          },
        },
      })
    );
    expect(mocks.materializeEventPlan).toHaveBeenCalledTimes(1);
    expect(mocks.materializeEventPlan.mock.calls[0][0].sourceKey).toBe(
      SAMPLE_PLAYBOOK_SOURCE_KEY
    );
  });

  it('refuses a second import of the same plan of record', async () => {
    seedHappyPath(sampleTemplate());
    mocks.prisma.eventPlanFindUnique.mockResolvedValue({ id: 'plan-existing' });
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: SAMPLE_PLAYBOOK_ID,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/already imported/i);
    expect(result.error).not.toMatch(/ATA/);
    expect(mocks.tx.projectCreate).not.toHaveBeenCalled();
    expect(txState.committed).toBe(false);
  });

  it('keeps the ATA key for a playbook-ata-2027 row left in a database', async () => {
    seedHappyPath(
      plainTemplate({ id: 'playbook-ata-2027', sectionsJson: [VALID_SECTION], figuresJson: [VALID_FIGURE] })
    );
    const first = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'playbook-ata-2027',
    });
    expect(first.success).toBe(true);
    expect(mocks.prisma.eventPlanFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { eventId_sourceKey: { eventId: 'evt1', sourceKey: LEGACY_ORGANIZER_PLAN_SOURCE_KEY } },
      })
    );
    expect(mocks.materializeEventPlan.mock.calls[0][0].sourceKey).toBe(LEGACY_ORGANIZER_PLAN_SOURCE_KEY);

    mocks.prisma.eventPlanFindUnique.mockResolvedValue({ id: 'plan-existing' });
    mocks.tx.projectCreate.mockClear();
    const second = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'playbook-ata-2027',
    });
    expect(second.success).toBe(false);
    expect(second.error).toMatch(/already imported/i);
    expect(mocks.tx.projectCreate).not.toHaveBeenCalled();
  });

  it('writes superseded history rows linked to their successor', async () => {
    seedHappyPath(
      plainTemplate({
        id: SAMPLE_PLAYBOOK_ID,
        itemsJson: [
          {
            title: 'Send acceptances first, then declines a week later',
            dueOffsetDays: -100,
            milestone: 'Program',
            priority: 'MEDIUM',
            sourceNumber: 15,
          },
        ],
        sectionsJson: [VALID_SECTION],
        figuresJson: [VALID_FIGURE],
      })
    );
    mocks.tx.taskCreate.mockImplementation(
      async (args: { data: { sourceNumber?: number | null } }) => ({
        id: `task-${args.data.sourceNumber ?? 'x'}`,
        sourceNumber: args.data.sourceNumber ?? null,
      })
    );
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: SAMPLE_PLAYBOOK_ID,
    });
    expect(result.success).toBe(true);
    const writes = mocks.tx.taskCreate.mock.calls.map((c) => c[0].data);
    const history = writes.filter((d) => d.tags?.includes('superseded'));
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      title: 'Send acceptances and declines in one batch',
      sourceNumber: 15,
      supersededById: 'task-15',
      milestoneId: 'ms-Program',
    });
  });

  it('does not key ordinary templates as a plan of record', async () => {
    seedHappyPath(
      plainTemplate({ sectionsJson: [VALID_SECTION], figuresJson: [VALID_FIGURE] })
    );
    const result = await createProjectFromPlaybookAction('ata-2027', 'evt1', {
      templateId: 'tpl-plain',
    });
    expect(result.success).toBe(true);
    expect(mocks.prisma.eventPlanFindUnique).not.toHaveBeenCalled();
    expect(mocks.materializeEventPlan.mock.calls[0][0].sourceKey).toBeNull();
  });
});

describe('parsePlaybookFigures', () => {
  it('treats absent and empty figures as nothing declared', () => {
    expect(parsePlaybookFigures(null).ok).toBe(true);
    expect(parsePlaybookFigures(undefined).ok).toBe(true);
    const empty = parsePlaybookFigures([]);
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.figures).toEqual([]);
  });

  it('fails closed on a declared invalid binding', () => {
    const r = parsePlaybookFigures([
      { key: 'x', label: 'X', binding: { kind: 'budget' } },
    ]);
    expect(r.ok).toBe(false);
  });

  it('accepts a well-formed figure spec', () => {
    const r = parsePlaybookFigures([VALID_FIGURE]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.figures[0]?.key).toBe('event_capacity');
  });
});

describe('parseCuratedPlaybookCatalog', () => {
  const base = {
    id: 'playbook-test',
    name: 'Test playbook',
    description: 'Fixture',
    items: PLAIN_ITEMS,
  };

  it('returns a template when items parse and plan content is absent', () => {
    const tpl = parseCuratedPlaybookCatalog(base);
    expect(tpl.items).toHaveLength(1);
    expect(tpl.sections).toEqual([]);
    expect(tpl.figures).toEqual([]);
  });

  it('throws when declared items, sections, or figures are invalid', () => {
    expect(() =>
      parseCuratedPlaybookCatalog({ ...base, items: 'nope' })
    ).toThrow(/items are invalid/);
    expect(() =>
      parseCuratedPlaybookCatalog({ ...base, sections: { title: 'x' } })
    ).toThrow(/sections are invalid/);
    expect(() =>
      parseCuratedPlaybookCatalog({
        ...base,
        figures: [{ key: 'x', binding: { kind: 'nope' } }],
      })
    ).toThrow(/figures are invalid/);
  });

  it('keeps declared valid sections and figures', () => {
    const tpl = parseCuratedPlaybookCatalog({
      ...base,
      sections: [VALID_SECTION],
      figures: [VALID_FIGURE],
    });
    expect(tpl.sections).toHaveLength(1);
    expect(tpl.figures).toHaveLength(1);
  });
});
