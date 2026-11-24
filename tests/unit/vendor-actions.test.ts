/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  vendorCreate: vi.fn(),
  vendorFindFirst: vi.fn(),
  vendorUpdate: vi.fn(),
  vendorDeleteMany: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    vendor: {
      create: mocks.vendorCreate,
      findFirst: mocks.vendorFindFirst,
      update: mocks.vendorUpdate,
      deleteMany: mocks.vendorDeleteMany,
    },
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  createVendorAction,
  updateVendorAction,
  deleteVendorAction,
} from '../../src/app/(admin)/organizer/events/[slug]/vendors/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.eventFindUnique.mockResolvedValue({
    id: 'event_1',
    slug: 'acme-2027',
  });
  mocks.vendorCreate.mockResolvedValue({ id: 'vendor_1' });
  mocks.vendorFindFirst.mockResolvedValue({ id: 'vendor_1' });
  mocks.vendorUpdate.mockResolvedValue({ id: 'vendor_1' });
  mocks.vendorDeleteMany.mockResolvedValue({ count: 1 });
});

describe('vendor actions (event-scoped + requireAdmin)', () => {
  it('creates a vendor scoped to the slug event id and requires admin', async () => {
    const result = await createVendorAction('acme-2027', 'event_1', {
      name: 'Acme AV',
      contactName: 'Ada',
      contactEmail: 'ada@example.com',
      contactPhone: null,
      website: null,
      quoteAmountCents: 125000,
      quoteReference: 'Q-42',
      quoteUrl: null,
      notes: null,
    });

    expect(result).toEqual({ success: true, id: 'vendor_1' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.vendorCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event_1',
          name: 'Acme AV',
          contactName: 'Ada',
          contactEmail: 'ada@example.com',
          quoteAmountCents: 125000,
          quoteReference: 'Q-42',
        }),
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/acme-2027/vendors'
    );
  });

  it('rejects create when eventId does not match slug', async () => {
    const result = await createVendorAction('acme-2027', 'event_other', {
      name: 'Acme AV',
    });
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.vendorCreate).not.toHaveBeenCalled();
  });

  it('rejects create when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await createVendorAction('acme-2027', 'event_1', {
      name: 'Acme AV',
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Unauthorized/);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.vendorCreate).not.toHaveBeenCalled();
  });

  it('does not update when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await updateVendorAction('acme-2027', 'vendor_1', {
      name: 'Acme AV',
    });
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.vendorUpdate).not.toHaveBeenCalled();
  });

  it('does not delete when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await deleteVendorAction('acme-2027', 'vendor_1');
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.vendorDeleteMany).not.toHaveBeenCalled();
  });

  it('updates only vendors that belong to the event', async () => {
    mocks.vendorFindFirst.mockResolvedValueOnce(null);
    const result = await updateVendorAction('acme-2027', 'vendor_x', {
      name: 'Moved',
    });
    expect(result).toEqual({
      success: false,
      error: 'Vendor not found for this event',
    });
    expect(mocks.vendorUpdate).not.toHaveBeenCalled();
  });

  it('updates a vendor within the event after requireAdmin', async () => {
    const result = await updateVendorAction('acme-2027', 'vendor_1', {
      name: 'Acme AV Co',
      quoteAmountCents: 9900,
    });
    expect(result).toEqual({ success: true, id: 'vendor_1' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.vendorFindFirst).toHaveBeenCalledWith({
      where: { id: 'vendor_1', eventId: 'event_1' },
      select: { id: true },
    });
    expect(mocks.vendorUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'vendor_1' },
        data: expect.objectContaining({
          name: 'Acme AV Co',
          quoteAmountCents: 9900,
        }),
      })
    );
  });

  it('deletes by vendorId + eventId', async () => {
    const result = await deleteVendorAction('acme-2027', 'vendor_1');
    expect(result).toEqual({ success: true });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'acme-2027',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.vendorDeleteMany).toHaveBeenCalledWith({
      where: { id: 'vendor_1', eventId: 'event_1' },
    });
  });

  it('rejects delete for cross-event vendor ids', async () => {
    mocks.vendorDeleteMany.mockResolvedValueOnce({ count: 0 });
    const result = await deleteVendorAction('acme-2027', 'vendor_other');
    expect(result).toEqual({
      success: false,
      error: 'Vendor not found for this event',
    });
  });

  it('rejects empty name before write', async () => {
    const result = await createVendorAction('acme-2027', 'event_1', {
      name: '   ',
    });
    expect(result.success).toBe(false);
    expect(mocks.vendorCreate).not.toHaveBeenCalled();
  });
});
