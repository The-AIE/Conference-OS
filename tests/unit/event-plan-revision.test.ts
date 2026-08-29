/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1642 item 1: EventPlan revisions are per-event and monotonic.
 * materializeEventPlan historically hardcoded revision: 1, so an event's
 * second plan collided with its first the moment @@unique([eventId, revision])
 * landed. These tests pin the max+1 assignment.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));

import { materializeEventPlan } from '@/lib/event-plan-server';

function makeTx(maxRevision: number | null) {
  const eventPlanCreate = vi.fn(async ({ data }: { data: { revision: number } }) => ({
    id: 'plan_new',
    revision: data.revision,
  }));
  const tx = {
    eventPlan: {
      aggregate: vi.fn(async () => ({ _max: { revision: maxRevision } })),
      create: eventPlanCreate,
    },
    eventPlanSection: {
      create: vi.fn(async ({ data }: { data: { sectionNumber: string } }) => ({
        id: `sec_${data.sectionNumber}`,
        sectionNumber: data.sectionNumber,
      })),
    },
    eventPlanFigure: { create: vi.fn(async () => ({ id: 'fig_1' })) },
    eventPlanFigureRef: { create: vi.fn(async () => ({})) },
  };
  return { tx, eventPlanCreate };
}

const baseArgs = {
  eventId: 'evt_1',
  projectId: 'proj_1',
  name: 'ATA 2027 Plan',
  actorId: 'user_1',
  sourceKey: null,
  anchorAt: null,
  markOfRecord: false,
  sections: [],
  figures: [],
  snapshot: { rooms: [], ticketTypes: [], event: null } as never,
};

describe('materializeEventPlan revision assignment (#1642)', () => {
  it('first plan for an event gets revision 1', async () => {
    const { tx, eventPlanCreate } = makeTx(null);
    await materializeEventPlan({ ...baseArgs, tx: tx as never });
    expect(eventPlanCreate).toHaveBeenCalledTimes(1);
    expect(eventPlanCreate.mock.calls[0]![0].data.revision).toBe(1);
  });

  it('subsequent plan gets max(revision) + 1, not a hardcoded 1', async () => {
    const { tx, eventPlanCreate } = makeTx(3);
    await materializeEventPlan({ ...baseArgs, tx: tx as never });
    expect(eventPlanCreate.mock.calls[0]![0].data.revision).toBe(4);
  });

  it('scopes the max-revision lookup to the plan’s own event', async () => {
    const { tx } = makeTx(2);
    await materializeEventPlan({ ...baseArgs, tx: tx as never });
    expect(tx.eventPlan.aggregate).toHaveBeenCalledWith({
      where: { eventId: 'evt_1' },
      _max: { revision: true },
    });
  });
});
