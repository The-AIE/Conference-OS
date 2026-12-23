/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #498 — Privileged admin mutations must write structured AuditLog entries.
 * Covers scholarship deny, discount code create/delete, and registration cancel.
 * (Scholarship approve + first-run admin claim covered in sibling unit tests.)
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  applicationFindUnique: vi.fn(),
  applicationUpdate: vi.fn(),
  discountCodeCreate: vi.fn(),
  discountCodeFindUnique: vi.fn(),
  discountCodeDelete: vi.fn(),
  registrationFindUnique: vi.fn(),
  registrationUpdate: vi.fn(),
  eventFindUnique: vi.fn(),
  auditLogCreate: vi.fn(),
  sendEmail: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEventBySlug: vi.fn(),
}));
vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/stripe', () => ({ getStripe: vi.fn() }));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
      registration: { findUnique: mocks.registrationFindUnique, update: mocks.registrationUpdate },
      groupSeat: { findUnique: async () => null },
      auditLog: { create: mocks.auditLogCreate },
    }),
    scholarshipApplication: {
      findUnique: mocks.applicationFindUnique,
      update: mocks.applicationUpdate,
    },
    discountCode: {
      create: mocks.discountCodeCreate,
      findUnique: mocks.discountCodeFindUnique,
      delete: mocks.discountCodeDelete,
    },
    registration: {
      findUnique: mocks.registrationFindUnique,
      update: mocks.registrationUpdate,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
  },
}));

import { updateScholarshipStatus } from '@/app/(public)/events/[eventSlug]/scholarships/actions';
import {
  cancelRegistration,
  createDiscountCode,
  deleteDiscountCode,
} from '@/app/(admin)/organizer/events/[slug]/tickets/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_clerk_1');
  mocks.sendEmail.mockResolvedValue(undefined);
  mocks.auditLogCreate.mockResolvedValue({ id: 'audit_1' });
  mocks.eventFindUnique.mockResolvedValue({ slug: 'test-conf' });
});

describe('privileged action audit trail (#498)', () => {
  it('writes scholarship.deny AuditLog when an admin denies an application', async () => {
    mocks.applicationFindUnique.mockResolvedValue({
      id: 'app-deny-1',
      firstName: 'Grace',
      lastName: 'Hopper',
      email: 'grace@example.com',
      eventId: 'event-1',
      status: 'PENDING',
      event: {
        id: 'event-1',
        name: 'Test Conf',
        scholarshipDenialDiscountPercent: null,
      },
    });
    mocks.applicationUpdate.mockResolvedValue({});

    const result = await updateScholarshipStatus('app-deny-1', 'DENIED');

    expect(result.success).toBe(true);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        action: 'scholarship.deny',
        entityType: 'ScholarshipApplication',
        entityId: 'app-deny-1',
        diff: {
          previousStatus: 'PENDING',
          status: 'DENIED',
          eventId: 'event-1',
          discountCodeId: null,
          consolationPercent: null,
        },
      },
    });
  });

  it('writes discount_code.create AuditLog on successful create', async () => {
    mocks.discountCodeFindUnique.mockResolvedValue(null);
    mocks.discountCodeCreate.mockResolvedValue({
      id: 'dc-1',
      eventId: 'event-1',
      code: 'EARLYBIRD',
      discountPercent: 20,
      discountAmount: null,
      maxUses: 50,
      expiresAt: null,
    });

    const result = await createDiscountCode({
      eventId: 'event-1',
      code: 'earlybird',
      discountPercent: 20,
      maxUses: 50,
    });

    expect(result).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ id: 'dc-1', code: 'EARLYBIRD' }),
      })
    );
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event-1',
    });
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        action: 'discount_code.create',
        entityType: 'DiscountCode',
        entityId: 'dc-1',
        diff: {
          eventId: 'event-1',
          code: 'EARLYBIRD',
          discountPercent: 20,
          discountAmount: null,
          maxUses: 50,
          expiresAt: null,
        },
      },
    });
  });

  it('writes discount_code.delete AuditLog on successful delete', async () => {
    mocks.discountCodeFindUnique.mockResolvedValue({
      id: 'dc-2',
      eventId: 'event-1',
      code: 'VIP50',
      discountPercent: 50,
      discountAmount: null,
      maxUses: 10,
      uses: 3,
    });
    mocks.discountCodeDelete.mockResolvedValue({});

    const result = await deleteDiscountCode('dc-2');

    expect(result).toEqual({ success: true });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        action: 'discount_code.delete',
        entityType: 'DiscountCode',
        entityId: 'dc-2',
        diff: {
          eventId: 'event-1',
          code: 'VIP50',
          discountPercent: 50,
          discountAmount: null,
          maxUses: 10,
          uses: 3,
        },
      },
    });
  });

  it('writes registration.cancel AuditLog when an admin cancels a registration', async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      id: 'reg-1',
      eventId: 'event-1',
      ticketTypeId: 'tt-1',
      status: 'CONFIRMED',
      email: 'attendee@example.com',
    });
    mocks.registrationUpdate.mockResolvedValue({
      id: 'reg-1',
      status: 'CANCELLED',
      ticketType: { id: 'tt-1' },
      discountCode: null,
    });

    const result = await cancelRegistration('reg-1');

    expect(result).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED' }),
      })
    );
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        actorType: 'HUMAN',
        actorId: 'admin_clerk_1',
        action: 'registration.cancel',
        entityType: 'Registration',
        entityId: 'reg-1',
        diff: {
          previousStatus: 'CONFIRMED',
          status: 'CANCELLED',
          eventId: 'event-1',
          ticketTypeId: 'tt-1',
        },
      },
    });
  });

  it('does not read or write when createDiscountCode is denied', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await createDiscountCode({
      eventId: 'event-1',
      code: 'earlybird',
      discountPercent: 20,
    });
    expect(result).toEqual({ error: 'Failed to create discount code' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event-1',
    });
    expect(mocks.discountCodeFindUnique).not.toHaveBeenCalled();
    expect(mocks.discountCodeCreate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('does not read or write when deleteDiscountCode is denied', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await deleteDiscountCode('dc-2');
    expect(result).toEqual({ error: 'Failed to delete discount code' });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.discountCodeFindUnique).not.toHaveBeenCalled();
    expect(mocks.discountCodeDelete).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('does not read or write when cancelRegistration is denied', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await cancelRegistration('reg-1');
    expect(result).toEqual({ error: 'Failed to cancel registration' });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.registrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('does not write AuditLog when discount create fails validation', async () => {
    const result = await createDiscountCode({
      eventId: 'event-1',
      code: '',
      discountPercent: 10,
    });

    expect(result).toEqual({ error: 'Discount code is required' });
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('does not write AuditLog when registration is missing', async () => {
    mocks.registrationFindUnique.mockResolvedValue(null);

    const result = await cancelRegistration('missing-reg');

    expect(result).toEqual({ error: 'Registration not found' });
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });
});
