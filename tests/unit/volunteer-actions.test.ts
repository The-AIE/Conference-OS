/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  getCurrentUser: vi.fn(),
  assertNotBot: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  assertNotDemoEventBySlug: vi.fn(),
  eventFindUnique: vi.fn(),
  needCreate: vi.fn(),
  needFindFirst: vi.fn(),
  needUpdate: vi.fn(),
  needDeleteMany: vi.fn(),
  signupCreate: vi.fn(),
  signupFindFirst: vi.fn(),
  signupUpdateMany: vi.fn(),
  attendeeConsentCreate: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/bot-protection', () => ({
  assertNotBot: mocks.assertNotBot,
}));

vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEvent: mocks.assertNotDemoEvent,
    assertNotDemoEventBySlug: mocks.assertNotDemoEventBySlug,
  };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    volunteerNeed: {
      create: mocks.needCreate,
      findFirst: mocks.needFindFirst,
      update: mocks.needUpdate,
      deleteMany: mocks.needDeleteMany,
    },
    volunteerSignup: {
      create: mocks.signupCreate,
      findFirst: mocks.signupFindFirst,
      updateMany: mocks.signupUpdateMany,
    },
    attendeeConsent: { create: mocks.attendeeConsentCreate },
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  createVolunteerNeedAction,
  deleteVolunteerNeedAction,
  updateVolunteerNeedAction,
  updateVolunteerSignupStatusAction,
} from '../../src/app/(admin)/organizer/events/[slug]/volunteers/actions';
import { submitVolunteerSignup } from '../../src/app/(public)/events/[eventSlug]/volunteers/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.getCurrentUser.mockResolvedValue(null);
  mocks.assertNotBot.mockResolvedValue({ ok: true });
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.assertNotDemoEventBySlug.mockResolvedValue(undefined);
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'acme-2027',
    name: 'Acme 2027',
  });
  mocks.needCreate.mockResolvedValue({ id: 'need_1' });
  mocks.needFindFirst.mockResolvedValue({ id: 'need_1' });
  mocks.needUpdate.mockResolvedValue({ id: 'need_1' });
  mocks.needDeleteMany.mockResolvedValue({ count: 1 });
  mocks.signupUpdateMany.mockResolvedValue({ count: 1 });
  mocks.signupFindFirst.mockResolvedValue(null);
  mocks.signupCreate.mockResolvedValue({ id: 'signup_1' });
  mocks.attendeeConsentCreate.mockResolvedValue({ id: 'consent_1' });
});

describe('organizer volunteer need actions', () => {
  it('creates a need scoped to the slug event id', async () => {
    const result = await createVolunteerNeedAction('acme-2027', 'event_1', {
      title: 'Registration desk',
      slotsNeeded: 3,
    });

    expect(result).toEqual({ success: true, id: 'need_1' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.assertNotDemoEvent).toHaveBeenCalledWith('event_1');
    expect(mocks.needCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event_1',
          title: 'Registration desk',
          slotsNeeded: 3,
        }),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/acme-2027/volunteers'
    );
  });

  it('rejects create when eventId does not match slug', async () => {
    const result = await createVolunteerNeedAction('acme-2027', 'event_other', {
      title: 'Registration desk',
    });
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.needCreate).not.toHaveBeenCalled();
  });

  it('rejects invalid need input before write', async () => {
    const result = await createVolunteerNeedAction('acme-2027', 'event_1', {
      title: '',
    });
    expect(result.success).toBe(false);
    expect(mocks.needCreate).not.toHaveBeenCalled();
  });

  it('updates only needs that belong to the event', async () => {
    mocks.needFindFirst.mockResolvedValueOnce(null);
    const result = await updateVolunteerNeedAction('acme-2027', 'need_x', {
      title: 'Moved',
    });
    expect(result).toEqual({
      success: false,
      error: 'Volunteer need not found for this event',
    });
    expect(mocks.needUpdate).not.toHaveBeenCalled();
  });

  it('deletes by needId + eventId', async () => {
    const result = await deleteVolunteerNeedAction('acme-2027', 'need_1');
    expect(result).toEqual({ success: true });
    expect(mocks.needDeleteMany).toHaveBeenCalledWith({
      where: { id: 'need_1', eventId: 'event_1' },
    });
  });

  it('does not read or write when requireEventPermission denies create', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await createVolunteerNeedAction('acme-2027', 'event_1', {
      title: 'Registration desk',
      slotsNeeded: 3,
    });
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.needCreate).not.toHaveBeenCalled();
  });

  it('does not read or write when requireEventPermission denies update', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await updateVolunteerNeedAction('acme-2027', 'need_1', {
      title: 'Registration desk',
    });
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.needUpdate).not.toHaveBeenCalled();
  });

  it('does not delete when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await deleteVolunteerNeedAction('acme-2027', 'need_1');
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.needDeleteMany).not.toHaveBeenCalled();
  });

  it('does not update a signup when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await updateVolunteerSignupStatusAction(
      'acme-2027',
      'signup_1',
      'CONFIRMED'
    );
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.signupUpdateMany).not.toHaveBeenCalled();
  });

  it('updates signup status only within the event', async () => {
    const result = await updateVolunteerSignupStatusAction(
      'acme-2027',
      'signup_1',
      'CONFIRMED'
    );
    expect(result).toEqual({ success: true });
    expect(mocks.signupUpdateMany).toHaveBeenCalledWith({
      where: { id: 'signup_1', eventId: 'event_1' },
      data: { status: 'CONFIRMED' },
    });
  });
});

describe('submitVolunteerSignup', () => {
  beforeEach(() => {
    mocks.needFindFirst.mockResolvedValue({
      id: 'need_1',
      eventId: 'event_1',
      slotsNeeded: 2,
      title: 'Registration desk',
      signups: [{ status: 'SIGNED_UP' }],
    });
  });

  it('creates a signup bound to the slug event and published need', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'user_clerk' });
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '555-0100',
      notes: 'Mornings',
      recordingRelease: true,
    });

    expect(result).toEqual({ success: true, id: 'signup_1' });
    expect(mocks.assertNotDemoEventBySlug).toHaveBeenCalledWith('acme-2027');
    expect(mocks.needFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'need_1',
          eventId: 'event_1',
          isPublished: true,
        }),
      })
    );
    expect(mocks.signupCreate).toHaveBeenCalledWith({
      data: {
        needId: 'need_1',
        eventId: 'event_1',
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        phone: '555-0100',
        notes: 'Mornings',
        clerkUserId: 'user_clerk',
        status: 'SIGNED_UP',
      },
      select: { id: true },
    });
  });

  it('#1666: returns a real error instead of the generic fallback on a demo-enabled event', async () => {
    const { DemoModeMutationError } = await import('@/lib/demo-mode-guard');
    mocks.assertNotDemoEventBySlug.mockRejectedValueOnce(new DemoModeMutationError());
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '555-0100',
      notes: 'Mornings',
      recordingRelease: true,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Demo Mode/i);
    expect(mocks.signupCreate).not.toHaveBeenCalled();
  });

  it('rejects a bot-classified request before any read or write (#960)', async () => {
    mocks.assertNotBot.mockResolvedValue({ ok: false, error: 'blocked' });
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '555-0100',
    });
    expect(result).toEqual({ success: false, error: 'blocked' });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.needFindFirst).not.toHaveBeenCalled();
    expect(mocks.signupCreate).not.toHaveBeenCalled();
  });

  it('rejects validation errors before any write', async () => {
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'A',
      email: 'bad',
    });
    expect(result.success).toBe(false);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.signupCreate).not.toHaveBeenCalled();
  });

  it('rejects when the need is full', async () => {
    mocks.needFindFirst.mockResolvedValue({
      id: 'need_1',
      eventId: 'event_1',
      slotsNeeded: 1,
      title: 'Registration desk',
      signups: [{ status: 'CONFIRMED' }],
    });
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      recordingRelease: true,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/full/i);
    expect(mocks.signupCreate).not.toHaveBeenCalled();
  });

  it('rejects duplicate active email for the same need', async () => {
    mocks.signupFindFirst.mockResolvedValue({ id: 'existing' });
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      recordingRelease: true,
    });
    expect(result).toEqual({
      success: false,
      error: 'You are already signed up for this volunteer need.',
    });
    expect(mocks.signupCreate).not.toHaveBeenCalled();
  });

  it('rejects unpublished or cross-event needs', async () => {
    mocks.needFindFirst.mockResolvedValue(null);
    const result = await submitVolunteerSignup('acme-2027', {
      needId: 'need_other',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      recordingRelease: true,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/not available/i);
    expect(mocks.signupCreate).not.toHaveBeenCalled();
  });
});
