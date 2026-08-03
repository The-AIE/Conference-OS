/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #972 round 10 review, MEDIUM finding: `notifyTaskAssigned` /
 * `notifyTaskBlocked` built their idempotency key with `Date.now()`, so two
 * calls describing the IDENTICAL transition (same task, same status change,
 * same resulting `updatedAt`) got two DIFFERENT keys — defeating the whole
 * point of an idempotency key and allowing a duplicate email on a
 * concurrent/replayed identical transition. The fix anchors the key to the
 * task row's `updatedAt` from the DB write that triggered the notification
 * (stable, unique per write) instead of wall-clock time.
 *
 * This exercises the real exported functions end-to-end (mocking only the
 * prisma/resend boundary the app hits), proving:
 *   1. Two calls with the SAME `updatedAt` (the "same transition, called
 *      twice" / replay case) produce the SAME idempotency key.
 *   2. Two calls with a DIFFERENT `updatedAt` (a genuinely later, separate
 *      transition) produce DIFFERENT keys, so real distinct transitions are
 *      still not deduped against each other.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventMemberFindFirst: vi.fn(),
  isResendConfigured: vi.fn(() => true),
  sendEmail: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    eventMember: { findFirst: mocks.eventMemberFindFirst },
  },
}));

vi.mock('@/lib/resend', () => ({
  isResendConfigured: () => mocks.isResendConfigured(),
  sendEmail: (...args: unknown[]) => mocks.sendEmail(...args),
}));

vi.mock('@/lib/public-app-url', () => ({
  publicAppUrl: (path: string) => `https://app.example${path}`,
}));

import { notifyTaskAssigned, notifyTaskBlocked } from '@/lib/project-task-notifications';

const BASE = {
  eventId: 'event_1',
  eventSlug: 'acme-2027',
  eventName: 'Acme 2027',
  projectId: 'project_1',
  projectName: 'Launch',
  taskId: 'task_1',
  taskTitle: 'Book AV vendor',
  actorClerkId: 'user_actor',
  assigneeClerkId: 'user_assignee',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isResendConfigured.mockReturnValue(true);
  mocks.eventMemberFindFirst.mockResolvedValue({
    email: 'assignee@example.com',
    userId: 'user_assignee',
  });
  mocks.sendEmail.mockResolvedValue({ success: true });
});

describe('notifyTaskAssigned idempotency key anchored to updatedAt (#972 round 10)', () => {
  it('produces the SAME idempotency key for two calls describing the identical transition', async () => {
    await notifyTaskAssigned({ ...BASE, updatedAt: '2026-08-01T12:00:00.000Z' });
    await notifyTaskAssigned({ ...BASE, updatedAt: '2026-08-01T12:00:00.000Z' });

    expect(mocks.sendEmail).toHaveBeenCalledTimes(2);
    const key1 = mocks.sendEmail.mock.calls[0][0].idempotencyKey as string;
    const key2 = mocks.sendEmail.mock.calls[1][0].idempotencyKey as string;
    expect(key1).toBe(key2);
  });

  it('produces DIFFERENT idempotency keys for two calls with different updatedAt (separate transitions)', async () => {
    await notifyTaskAssigned({ ...BASE, updatedAt: '2026-08-01T12:00:00.000Z' });
    await notifyTaskAssigned({ ...BASE, updatedAt: '2026-08-01T12:05:00.000Z' });

    const key1 = mocks.sendEmail.mock.calls[0][0].idempotencyKey as string;
    const key2 = mocks.sendEmail.mock.calls[1][0].idempotencyKey as string;
    expect(key1).not.toBe(key2);
  });

  it('never contains a wall-clock timestamp not passed in by the caller', async () => {
    const before = Date.now();
    await notifyTaskAssigned({ ...BASE, updatedAt: '2026-08-01T12:00:00.000Z' });
    const after = Date.now();

    const key = mocks.sendEmail.mock.calls[0][0].idempotencyKey as string;
    expect(key).toBe('project-task-assigned-task_1-user_assignee-2026-08-01T12:00:00.000Z');
    // Sanity: the key is stable and doesn't embed anything from the
    // before/after `Date.now()` window this test executed in.
    expect(key).not.toContain(String(before).slice(0, 8));
    expect(key).not.toContain(String(after).slice(0, 8));
  });
});

describe('notifyTaskBlocked idempotency key anchored to updatedAt (#972 round 10)', () => {
  it('produces the SAME idempotency key for two calls describing the identical transition', async () => {
    await notifyTaskBlocked({
      ...BASE,
      blockedReason: 'Vendor unresponsive',
      updatedAt: '2026-08-01T12:00:00.000Z',
    });
    await notifyTaskBlocked({
      ...BASE,
      blockedReason: 'Vendor unresponsive',
      updatedAt: '2026-08-01T12:00:00.000Z',
    });

    expect(mocks.sendEmail).toHaveBeenCalledTimes(2);
    const key1 = mocks.sendEmail.mock.calls[0][0].idempotencyKey as string;
    const key2 = mocks.sendEmail.mock.calls[1][0].idempotencyKey as string;
    expect(key1).toBe(key2);
  });

  it('produces DIFFERENT idempotency keys for two calls with different updatedAt (separate transitions)', async () => {
    await notifyTaskBlocked({
      ...BASE,
      blockedReason: 'Vendor unresponsive',
      updatedAt: '2026-08-01T12:00:00.000Z',
    });
    await notifyTaskBlocked({
      ...BASE,
      blockedReason: 'Vendor unresponsive',
      updatedAt: '2026-08-01T13:00:00.000Z',
    });

    const key1 = mocks.sendEmail.mock.calls[0][0].idempotencyKey as string;
    const key2 = mocks.sendEmail.mock.calls[1][0].idempotencyKey as string;
    expect(key1).not.toBe(key2);
  });
});
