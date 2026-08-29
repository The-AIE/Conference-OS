/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1642 item 6: acknowledgePlanFigureAction stores the live server-resolved
 * value only after it matches the raw value the operator saw. Mismatch
 * stores nothing and returns the fresh live value.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIGURE_ACK_UNAVAILABLE,
  FIGURE_ACK_VALUE_MOVED,
  resolveFigureBinding,
  type FigureResolveInput,
} from '../../src/lib/event-plan-figure-core';

const { mocks } = vi.hoisted(() => ({
  mocks: {
    requireEventMemberAction: vi.fn(),
    loadLiveFigureSnapshot: vi.fn(),
    revalidatePath: vi.fn(),
    eventFindUnique: vi.fn(),
    figureFindFirst: vi.fn(),
    figureUpdate: vi.fn(),
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    eventPlanFigure: {
      findFirst: mocks.figureFindFirst,
      update: mocks.figureUpdate,
    },
  },
}));

vi.mock('@/lib/event-member', () => ({
  requireEventMemberAction: mocks.requireEventMemberAction,
}));

vi.mock('@/lib/event-plan-server', () => ({
  loadLiveFigureSnapshot: mocks.loadLiveFigureSnapshot,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import { acknowledgePlanFigureAction } from '../../src/app/(admin)/organizer/events/[slug]/projects/plan-actions';

const EVENT = { id: 'evt1', slug: 'ata-2027' };
const PLAN_ID = 'plan1';
const FIGURE_ID = 'fig1';
const PROJECT_ID = 'proj1';

const SNAPSHOT: FigureResolveInput = {
  event: { id: EVENT.id, totalCapacity: 3000 },
  rooms: [
    {
      id: 'r1',
      name: 'Main stage',
      capacity: 1450,
      roomType: 'MAIN_STAGE',
      isActive: true,
    },
  ],
  ticketTypes: [
    {
      id: 't1',
      price: 129900,
      quantity: 1240,
      isScholarship: false,
      isComped: false,
    },
  ],
};

const TUESDAY_HEADROOM = { kind: 'headroom' as const, day: 'tuesday' as const };
const LIVE_VALUE = resolveFigureBinding(TUESDAY_HEADROOM, SNAPSHOT).value;

function seedHappyPath(binding: unknown = TUESDAY_HEADROOM) {
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.requireEventMemberAction.mockResolvedValue({
    kind: 'member',
    clerkUserId: 'user1',
    eventMemberRole: 'ADMIN',
    memberId: 'mem1',
  });
  mocks.figureFindFirst.mockResolvedValue({
    id: FIGURE_ID,
    bindingJson: binding,
    plan: { projectId: PROJECT_ID },
  });
  mocks.loadLiveFigureSnapshot.mockResolvedValue(SNAPSHOT);
  mocks.figureUpdate.mockResolvedValue({ id: FIGURE_ID });
}

describe('acknowledgePlanFigureAction (#1642 item 6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedHappyPath();
  });

  it('match-ack succeeds and stores the server-resolved value, not a client-only number', async () => {
    expect(LIVE_VALUE).toBe(1450 - 1240);

    const result = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      LIVE_VALUE
    );

    expect(result).toEqual({ success: true, data: { value: LIVE_VALUE } });
    expect(mocks.figureUpdate).toHaveBeenCalledTimes(1);
    const update = mocks.figureUpdate.mock.calls[0]?.[0] as {
      where: { id: string };
      data: { acknowledgedValue: number | null; acknowledgedByClerkId: string };
    };
    expect(update.where.id).toBe(FIGURE_ID);
    expect(update.data.acknowledgedValue).toBe(LIVE_VALUE);
    expect(update.data.acknowledgedByClerkId).toBe('user1');
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it('mismatch rejects, stores nothing, and returns the fresh live value', async () => {
    const result = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      200
    );

    expect(result).toEqual({
      success: false,
      error: 'Figure value changed while you were reviewing',
      code: FIGURE_ACK_VALUE_MOVED,
      data: { liveValue: LIVE_VALUE },
    });
    expect(mocks.figureUpdate).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('unavailable figures cannot be acknowledged even when displayedValue is null', async () => {
    seedHappyPath({ kind: 'headroom', day: 'sunday' });
    mocks.loadLiveFigureSnapshot.mockResolvedValue({
      ...SNAPSHOT,
      rooms: [],
    });

    const result = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      null
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.code).toBe(FIGURE_ACK_UNAVAILABLE);
    expect(result.data).toEqual({ liveValue: null });
    expect(mocks.figureUpdate).not.toHaveBeenCalled();
  });

  it('rejects a missing or non-finite displayed value without writing', async () => {
    const missing = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      undefined as unknown as number
    );
    expect(missing.success).toBe(false);
    expect(mocks.figureUpdate).not.toHaveBeenCalled();

    const nan = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      Number.NaN
    );
    expect(nan.success).toBe(false);
    expect(mocks.figureUpdate).not.toHaveBeenCalled();
  });

  it('all-day / unbound headroom still acknowledges keynote-room live value', async () => {
    seedHappyPath({ kind: 'headroom' });
    const live = resolveFigureBinding({ kind: 'headroom' }, SNAPSHOT).value;
    expect(live).toBe(1450 - 1240);

    const result = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      live
    );
    expect(result).toEqual({ success: true, data: { value: live } });
    expect(mocks.figureUpdate).toHaveBeenCalledTimes(1);
    const update = mocks.figureUpdate.mock.calls[0]?.[0] as {
      data: { acknowledgedValue: number | null };
    };
    expect(update.data.acknowledgedValue).toBe(live);
  });

  // Round-2 review finding: event_capacity resolves to null when
  // Event.totalCapacity is unset WITHOUT being "unavailable". A null live
  // value is unacknowledgeable — storing acknowledgedValue: null can
  // never stick (figureStaleState(null, null) stays 'unacked' forever).
  it('numeric displayed value against a null live value rejects without writing', async () => {
    seedHappyPath({ kind: 'event_capacity' });
    mocks.loadLiveFigureSnapshot.mockResolvedValue({
      ...SNAPSHOT,
      event: { id: EVENT.id, totalCapacity: null },
    });

    const result = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      3000
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.code).toBe('UNAVAILABLE');
    expect(result.error).toBe('Figure has no live value to acknowledge');
    expect(result.data?.liveValue).toBeNull();
    expect(mocks.figureUpdate).not.toHaveBeenCalled();
  });

  it('null displayed value against a null live value cannot slip through as a match', async () => {
    seedHappyPath({ kind: 'event_capacity' });
    mocks.loadLiveFigureSnapshot.mockResolvedValue({
      ...SNAPSHOT,
      event: { id: EVENT.id, totalCapacity: null },
    });

    const result = await acknowledgePlanFigureAction(
      EVENT.slug,
      EVENT.id,
      PLAN_ID,
      FIGURE_ID,
      null
    );

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.code).toBe('UNAVAILABLE');
    expect(mocks.figureUpdate).not.toHaveBeenCalled();
  });
});
