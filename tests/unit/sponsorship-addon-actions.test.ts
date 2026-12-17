/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #734 — sponsorship add-on create/update/delete money path + event scoping.
 * Reproduces: dollars→cents math, Zod partial defaults not clobbering on update,
 * slug/eventId binding, cross-event reject.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, appError } from '@/lib/errors';
import type * as SponsorshipModule from '@/lib/services/sponsorship';
import type * as LoggerModule from '@/lib/logger';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  sponsorAddOnCount: vi.fn(),
  sponsorAddOnFindFirst: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  createAddOn: vi.fn(),
  updateAddOn: vi.fn(),
  deleteAddOn: vi.fn(),
  purchaseAddOn: vi.fn(),
  removeAddOnPurchase: vi.fn(),
  revalidatePath: vi.fn(),
  transaction: vi.fn(),
  purchasedCount: vi.fn(),
  deleteMany: vi.fn(),
  log: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: mocks.transaction,
    event: { findUnique: mocks.eventFindUnique },
    sponsorAddOn: {
      count: mocks.sponsorAddOnCount,
      findFirst: mocks.sponsorAddOnFindFirst,
    },
    eventSponsor: { findFirst: mocks.eventSponsorFindFirst },
  },
}));

vi.mock('@/lib/services/sponsorship', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const actual = await importOriginal<typeof import('@/lib/services/sponsorship')>();
  return {
    ...actual,
    createAddOn: mocks.createAddOn,
    updateAddOn: mocks.updateAddOn,
    deleteAddOn: mocks.deleteAddOn,
    purchaseAddOn: mocks.purchaseAddOn,
    removeAddOnPurchase: mocks.removeAddOnPurchase,
  };
});

vi.mock('@/lib/logger', async original => ({
  ...await original<typeof LoggerModule>(),
  createLogger: () => ({ error: mocks.log, warn: mocks.log }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  createAddOnAction,
  updateAddOnAction,
  deleteAddOnAction,
  assignAddOnAction,
  removeAddOnAssignmentAction,
} from '../../src/app/(admin)/organizer/events/[slug]/sponsorship/actions';
import { parseAddOnFormInput } from '@/lib/sponsorship-addon-form';
import {
  addOnInputSchema,
  addOnUpdateSchema,
} from '@/lib/services/sponsorship';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.getCurrentUser.mockResolvedValue({ id: 'admin_1' });
  mocks.eventFindUnique.mockResolvedValue({ id: 'event_1', slug: 'ai-space-jam' });
  mocks.sponsorAddOnCount.mockResolvedValue(2);
  mocks.createAddOn.mockResolvedValue({ id: 'addon_1' });
  mocks.updateAddOn.mockResolvedValue({ id: 'addon_1' });
  mocks.deleteAddOn.mockResolvedValue({ id: 'addon_1' });
  mocks.purchaseAddOn.mockResolvedValue({ id: 'purchase_1' });
  mocks.removeAddOnPurchase.mockResolvedValue({ id: 'purchase_1' });
  mocks.eventSponsorFindFirst.mockResolvedValue({ id: 'es_1' });
  mocks.sponsorAddOnFindFirst.mockResolvedValue({ id: 'addon_1' });
  mocks.purchasedCount.mockResolvedValue(2);
  mocks.transaction.mockImplementation(async run => run({
    sponsorAddOn: { findFirst: mocks.sponsorAddOnFindFirst, deleteMany: mocks.deleteMany },
    eventSponsorAddOn: { count: mocks.purchasedCount },
  }));
});

describe('parseAddOnFormInput (dollars → cents)', () => {
  it('converts whole-dollar prices to integer cents', () => {
    const parsed = parseAddOnFormInput({
      name: 'Evening Reception',
      description: 'Host the reception',
      priceDollars: '15000',
      inventory: '2',
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        name: 'Evening Reception',
        description: 'Host the reception',
        price: 1_500_000,
        inventory: 2,
      },
    });
  });

  it('handles empty price as $0 and empty inventory as 1', () => {
    const parsed = parseAddOnFormInput({
      name: 'Comp logo',
      priceDollars: '',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.price).toBe(0);
      expect(parsed.value.inventory).toBe(1);
    }
  });

  it('rejects NaN / negative / empty name', () => {
    expect(parseAddOnFormInput({ name: '', priceDollars: '100' }).ok).toBe(false);
    expect(parseAddOnFormInput({ name: 'X', priceDollars: 'abc' }).ok).toBe(false);
    expect(parseAddOnFormInput({ name: 'X', priceDollars: '-5' }).ok).toBe(false);
    expect(
      parseAddOnFormInput({ name: 'X', priceDollars: '10', inventory: '0' }).ok
    ).toBe(false);
  });

  it('rounds fractional dollars without float drift (e.g. $10.99)', () => {
    const parsed = parseAddOnFormInput({
      name: 'Swag',
      priceDollars: '10.99',
      inventory: '1',
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.price).toBe(1099);
  });
});

describe('add-on Zod schemas (update must not apply create defaults)', () => {
  it('create schema applies inventory/displayOrder/isActive defaults', () => {
    const data = addOnInputSchema.parse({
      name: 'Badge',
      price: 500_00,
    });
    expect(data.inventory).toBe(1);
    expect(data.displayOrder).toBe(0);
    expect(data.isActive).toBe(true);
  });

  it('update schema does NOT inject defaults for omitted keys (#734 root cause)', () => {
    const data = addOnUpdateSchema.parse({
      name: 'Badge sponsor',
      price: 1_000_000,
      inventory: 1,
    });
    // Critical: displayOrder / isActive must stay undefined so Prisma does not
    // rewrite them to 0 / true on every edit.
    expect(data).toEqual({
      name: 'Badge sponsor',
      price: 1_000_000,
      inventory: 1,
    });
    expect('displayOrder' in data).toBe(false);
    expect('isActive' in data).toBe(false);
  });
});

describe('createAddOnAction', () => {
  it('creates with slug-resolved event id, cents price, and next displayOrder', async () => {
    const result = await createAddOnAction('ai-space-jam', 'event_1', {
      name: 'Lanyard / Badge Sponsor',
      description: 'Logo on every badge',
      price: 1_000_000, // $10,000
      inventory: 1,
    });

    expect(result).toEqual({ success: true });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: 'ai-space-jam' },
      select: { id: true, slug: true },
    });
    expect(mocks.createAddOn).toHaveBeenCalledWith(
      'event_1',
      expect.objectContaining({
        name: 'Lanyard / Badge Sponsor',
        description: 'Logo on every badge',
        price: 1_000_000,
        inventory: 1,
        displayOrder: 2, // existingCount
        isActive: true,
      })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/ai-space-jam/sponsorship'
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/events/ai-space-jam/sponsors/prospectus'
    );
  });

  it('rejects when client eventId does not match the route slug', async () => {
    const result = await createAddOnAction('ai-space-jam', 'event_SPOOFED', {
      name: 'Evil',
      price: 100,
      inventory: 1,
    });
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.createAddOn).not.toHaveBeenCalled();
  });

  it('surfaces requireAdmin failures without writing', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(appError('ERR_AUTH_002', { message: 'Unauthorized' }));
    const result = await createAddOnAction('ai-space-jam', 'event_1', {
      name: 'X',
      price: 0,
      inventory: 1,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Unauthorized/);
    expect(mocks.createAddOn).not.toHaveBeenCalled();
  });
});

describe('updateAddOnAction', () => {
  it('updates with event-scoped service call and does not invent displayOrder', async () => {
    const result = await updateAddOnAction('ai-space-jam', 'addon_1', {
      name: 'Charging Sponsor',
      description: 'Branded charging stations',
      price: 750_000, // $7,500
      inventory: 1,
    });

    expect(result).toEqual({ success: true });
    expect(mocks.updateAddOn).toHaveBeenCalledWith(
      'event_1',
      'addon_1',
      {
        name: 'Charging Sponsor',
        description: 'Branded charging stations',
        price: 750_000,
        inventory: 1,
      },
    );
    // Must not pass displayOrder/isActive when the client omitted them.
    const payload = mocks.updateAddOn.mock.calls[0]![2] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('displayOrder');
    expect(payload).not.toHaveProperty('isActive');
  });

  it('rejects update when the event slug is unknown', async () => {
    mocks.eventFindUnique.mockResolvedValueOnce(null);
    const result = await updateAddOnAction('missing', 'addon_1', { name: 'X' });
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.updateAddOn).not.toHaveBeenCalled();
  });
});

describe('deleteAddOnAction', () => {
  it('deletes with event scope', async () => {
    const result = await deleteAddOnAction('ai-space-jam', 'addon_1');
    expect(result).toEqual({ success: true });
    expect(mocks.deleteAddOn).toHaveBeenCalledWith('event_1', 'addon_1');
  });

  it('surfaces in-use delete errors from the service', async () => {
    const actual = await vi.importActual<typeof SponsorshipModule>('@/lib/services/sponsorship');
    mocks.deleteAddOn.mockImplementationOnce(actual.deleteAddOn);
    const result = await deleteAddOnAction('ai-space-jam', 'addon_1');
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    await expect(mocks.transaction.mock.results[0].value).rejects.toBeInstanceOf(AppError);
    await expect(mocks.transaction.mock.results[0].value).rejects.toMatchObject({ code: 'ERR_API_001', exposeMessage: true });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Cannot delete/);
    expect(result).toEqual({ success: false, error: 'Cannot delete: 2 sponsor(s) have purchased this add-on.' });
    expect(mocks.sponsorAddOnFindFirst).toHaveBeenCalledWith({ where: { id: 'addon_1', eventId: 'event_1' }, select: { id: true } });
    expect(mocks.purchasedCount).toHaveBeenCalledWith({ where: { addOnId: 'addon_1' } });
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.log.mock.calls).toEqual([['Sponsorship action failed:', undefined, { name: 'AppError', code: 'ERR_API_001' }]]);
  });
});

it.each([false, true])('suppresses unexpected production delete diagnostics even with typed lookalike metadata (%s)', async lookalike => {
  const actual = await vi.importActual<typeof SponsorshipModule>('@/lib/services/sponsorship');
  mocks.deleteAddOn.mockImplementationOnce(actual.deleteAddOn);
  const message = 'Cannot delete: diagnostic sentinel from an unexpected failure.';
  const error = Object.assign(new Error(message), {
    stack: message, cause: { message }, payload: { nested: [message] },
    ...(lookalike ? { name: 'AppError', code: 'ERR_API_001', exposeMessage: true } : {}),
  });
  mocks.purchasedCount.mockRejectedValueOnce(error);
  const result = await deleteAddOnAction('ai-space-jam', 'addon_1');
  expect(mocks.purchasedCount).toHaveBeenCalledTimes(1);
  await expect(mocks.purchasedCount.mock.results[0].value).rejects.toBe(error);
  expect(result).toEqual({ success: false, error: 'Something went wrong' });
  expect(mocks.deleteMany).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
  expect(mocks.log.mock.calls).toEqual([['Sponsorship action failed:', undefined, { name: 'Error', code: 'UNKNOWN' }]]);
});

describe('assignAddOnAction / removeAddOnAssignmentAction', () => {
  it('assigns only when both sponsor and add-on belong to the slug event', async () => {
    const result = await assignAddOnAction('ai-space-jam', 'es_1', 'addon_1');
    expect(result).toEqual({ success: true });
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith({
      where: { id: 'es_1', eventId: 'event_1' },
      select: { id: true },
    });
    expect(mocks.sponsorAddOnFindFirst).toHaveBeenCalledWith({
      where: { id: 'addon_1', eventId: 'event_1' },
      select: { id: true },
    });
    expect(mocks.purchaseAddOn).toHaveBeenCalledWith('event_1', 'es_1', 'addon_1');
  });

  it('rejects assign when add-on is not on the event', async () => {
    mocks.sponsorAddOnFindFirst.mockResolvedValueOnce(null);
    const result = await assignAddOnAction('ai-space-jam', 'es_1', 'addon_other');
    expect(result).toEqual({
      success: false,
      error: 'Add-on not found for this event.',
    });
    expect(mocks.purchaseAddOn).not.toHaveBeenCalled();
  });

  it('removes assignment after event-sponsor ownership check', async () => {
    const result = await removeAddOnAssignmentAction('ai-space-jam', 'es_1', 'addon_1');
    expect(result).toEqual({ success: true });
    expect(mocks.removeAddOnPurchase).toHaveBeenCalledWith('event_1', 'es_1', 'addon_1');
  });
});
