/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1193: changing Event.startDate/endDate with existing Session rows must
 * never silently strand or silently purge the schedule. Covers:
 * 1. date change + zero sessions → silent update, no confirmation needed
 * 2. date change + sessions + keep → dates updated, sessions untouched
 * 3. date change + sessions + clear → sessions deleted, audit row, dates updated
 * 4. date change + sessions + no choice → needs_schedule_confirmation (no write)
 * 5. no date change + clear option → must NOT purge (stale client guard)
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  cfpUpdateMany: vi.fn(),
  sessionDeleteMany: vi.fn(),
  auditLogCreate: vi.fn(),
  transactionOptions: vi.fn(),
}));

const mockTx = {
  event: { update: mocks.eventUpdate },
  cfpSubmission: { updateMany: mocks.cfpUpdateMany },
  session: { deleteMany: mocks.sessionDeleteMany },
  auditLog: { create: mocks.auditLogCreate },
};

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    $transaction: (fn: (tx: typeof mockTx) => unknown, options?: unknown) => {
      mocks.transactionOptions(options);
      return fn(mockTx);
    },
  },
}));
vi.mock('@/lib/integrations/slack', () => ({
  normalizeSlackWebhookUrl: vi.fn(),
  sendSlackMessage: vi.fn(),
  SLACK_TRIGGERS: [],
  toSlackSettingsDto: vi.fn(),
}));
vi.mock('@/lib/integrations/discord', () => ({
  normalizeDiscordWebhookUrl: vi.fn(),
  sendDiscordMessage: vi.fn(),
  DISCORD_TRIGGERS: [],
  toDiscordSettingsDto: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  reachedTicketMilestones: vi.fn(() => []),
}));

import { updateEventDetails } from '@/app/(admin)/organizer/events/[slug]/settings/actions';

const basePayload = {
  name: 'Cosmic',
  slug: 'cosmic-2027',
  description: null as string | null,
  status: 'DRAFT' as const,
  eventFormat: 'IN_PERSON' as const,
  eventType: 'CONFERENCE' as const,
  timezone: 'America/New_York',
  bannerUrl: null as string | null,
  websiteUrl: null as string | null,
  xHandle: null as string | null,
  linkedinUrl: null as string | null,
  hashtag: null as string | null,
};

const originalStart = new Date('2027-04-08T12:00:00.000Z');
const originalEnd = new Date('2027-04-09T20:00:00.000Z');
const newStart = new Date('2028-04-08T00:00:00.000Z');
const newEnd = new Date('2028-04-09T00:00:00.000Z');

function mockExisting(sessionCount: number, overrides?: {
  startDate?: Date;
  endDate?: Date;
}) {
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event-1',
    slug: 'cosmic-2027',
    name: 'Cosmic',
    status: 'DRAFT',
    seedBatch: null,
    startDate: overrides?.startDate ?? originalStart,
    endDate: overrides?.endDate ?? originalEnd,
    _count: { sessions: sessionCount },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin-1');
  mocks.eventUpdate.mockImplementation(({ data }) =>
    Promise.resolve({
      id: 'event-1',
      slug: data.slug ?? 'cosmic-2027',
      name: data.name ?? 'Cosmic',
      startDate: data.startDate,
      endDate: data.endDate,
    })
  );
  mocks.cfpUpdateMany.mockResolvedValue({ count: 0 });
  mocks.sessionDeleteMany.mockResolvedValue({ count: 0 });
  mocks.auditLogCreate.mockResolvedValue({ id: 'audit-1' });
});

describe('updateEventDetails schedule purge on date change (#1193)', () => {
  it('date change with zero sessions updates silently (no confirmation, no purge)', async () => {
    mockExisting(0);

    const result = await updateEventDetails('event-1', {
      ...basePayload,
      startDate: newStart,
      endDate: newEnd,
    });

    expect(result).toEqual({
      status: 'updated',
      event: expect.objectContaining({
        id: 'event-1',
        startDate: newStart,
        endDate: newEnd,
      }),
    });
    expect(mocks.sessionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: expect.objectContaining({
        startDate: newStart,
        endDate: newEnd,
      }),
    });
  });

  it('date change with sessions and no choice returns needs_schedule_confirmation without writing', async () => {
    mockExisting(4);

    const result = await updateEventDetails('event-1', {
      ...basePayload,
      startDate: newStart,
      endDate: newEnd,
    });

    expect(result).toEqual({
      status: 'needs_schedule_confirmation',
      sessionCount: 4,
    });
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
    expect(mocks.sessionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('date change with sessions + keep updates dates and leaves sessions untouched', async () => {
    mockExisting(3);

    const result = await updateEventDetails(
      'event-1',
      {
        ...basePayload,
        startDate: newStart,
        endDate: newEnd,
      },
      { scheduleOnDateChange: 'keep' }
    );

    expect(result.status).toBe('updated');
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: expect.objectContaining({
        startDate: newStart,
        endDate: newEnd,
      }),
    });
    expect(mocks.sessionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('date change with sessions + clear deletes sessions, audits, and updates dates in one transaction', async () => {
    mockExisting(5);
    mocks.sessionDeleteMany.mockResolvedValue({ count: 5 });
    mocks.cfpUpdateMany.mockResolvedValue({ count: 2 });

    const result = await updateEventDetails(
      'event-1',
      {
        ...basePayload,
        startDate: newStart,
        endDate: newEnd,
      },
      { scheduleOnDateChange: 'clear' }
    );

    expect(result.status).toBe('updated');

    // CFP FK has no onDelete Cascade — must null before deleteMany.
    expect(mocks.cfpUpdateMany).toHaveBeenCalledWith({
      where: { eventId: 'event-1', sessionId: { not: null } },
      data: { sessionId: null },
    });
    expect(mocks.sessionDeleteMany).toHaveBeenCalledWith({
      where: { eventId: 'event-1' },
    });
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: 'HUMAN',
        actorId: 'admin-1',
        action: 'event.schedule_purged_on_date_change',
        entityType: 'Event',
        entityId: 'event-1',
        diff: {
          deletedSessionCount: 5,
          previousStartDate: originalStart.toISOString(),
          previousEndDate: originalEnd.toISOString(),
          newStartDate: newStart.toISOString(),
          newEndDate: newEnd.toISOString(),
        },
      },
    });
    expect(mocks.eventUpdate).toHaveBeenCalledWith({
      where: { id: 'event-1' },
      data: expect.objectContaining({
        startDate: newStart,
        endDate: newEnd,
      }),
    });
    // All of the above ran on the same mockTx via $transaction.
    expect(mocks.transactionOptions).toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/cosmic-2027/schedule'
    );
  });

  it('does not purge when dates are unchanged even if clear is passed', async () => {
    mockExisting(7);

    // Same calendar days as existing (UTC keys match form date-only values).
    const result = await updateEventDetails(
      'event-1',
      {
        ...basePayload,
        startDate: new Date('2027-04-08T00:00:00.000Z'),
        endDate: new Date('2027-04-09T00:00:00.000Z'),
      },
      { scheduleOnDateChange: 'clear' }
    );

    expect(result.status).toBe('updated');
    expect(mocks.sessionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.eventUpdate).toHaveBeenCalled();
  });
});
