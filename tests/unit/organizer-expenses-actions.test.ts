/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * INVENTORY — src/app/(admin)/organizer/events/[slug]/expenses/actions.ts
 * (no $transaction on any export)
 *
 * Gate: requireEventPermission('event:manage', { eventSlug: slug }), which returns requireAdmin().
 * createExpenseCategoryAction — requireAdmin (throw→fail()); slug/eventId mismatch→Event not found; write expenses.createExpenseCategory; happy {success:true}
 * updateExpenseCategoryAction — requireAdmin deny; missing event; category not in event; write updateExpenseCategory; happy
 * deleteExpenseCategoryAction — requireAdmin deny; missing event; category not in event; write deleteExpenseCategory; happy
 * createExpenseItemAction — requireAdmin deny; missing event; category not in event; vendorId not in event; write createExpenseItem (vendorId null when cleared, incurredOn Date); happy
 * updateExpenseItemAction — requireAdmin deny; missing event; item not in event; vendor not in event; write updateExpenseItem; happy
 * deleteExpenseItemAction — requireAdmin deny; missing event; item not in event; write deleteExpenseItem; happy
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  categoryFindFirst: vi.fn(),
  itemFindFirst: vi.fn(),
  vendorFindFirst: vi.fn(),
  createCategory: vi.fn(),
  updateCategory: vi.fn(),
  deleteCategory: vi.fn(),
  createItem: vi.fn(),
  updateItem: vi.fn(),
  deleteItem: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    expenseCategory: { findFirst: mocks.categoryFindFirst },
    expenseItem: { findFirst: mocks.itemFindFirst },
    vendor: { findFirst: mocks.vendorFindFirst },
  },
}));
vi.mock('@/lib/services/expenses', () => ({
  createExpenseCategory: mocks.createCategory,
  updateExpenseCategory: mocks.updateCategory,
  deleteExpenseCategory: mocks.deleteCategory,
  createExpenseItem: mocks.createItem,
  updateExpenseItem: mocks.updateItem,
  deleteExpenseItem: mocks.deleteItem,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import {
  createExpenseCategoryAction,
  createExpenseItemAction,
  deleteExpenseCategoryAction,
  deleteExpenseItemAction,
  updateExpenseCategoryAction,
  updateExpenseItemAction,
} from '@/app/(admin)/organizer/events/[slug]/expenses/actions';

const SLUG = 'example-conf-2027';
const EVENT = { id: 'evt-1', slug: SLUG };
const FOREIGN_EVENT_ID = 'evt-other';
const FOREIGN_CATEGORY_ID = 'cat-x';
const FOREIGN_ITEM_ID = 'item-x';
const FOREIGN_VENDOR_ID = 'ven-other';
const ITEM = {
  description: 'Venue deposit',
  budgetedCents: 50000,
  incurredOn: '2026-09-01',
};

type LookupArgs = {
  where?: {
    id?: string;
    slug?: string;
    eventId?: string;
    category?: { eventId?: string };
  };
};

/** Slug lookup only; `where: { id: slug }` with slug example-conf-2027 misses evt-1. */
function eventForWhere({ where }: LookupArgs = {}) {
  return where?.slug === SLUG ? EVENT : null;
}

/** Foreign-event rows exist; they surface only when the eventId filter is absent. */
function categoryForWhere({ where }: LookupArgs = {}) {
  if (where?.eventId === EVENT.id) {
    return where.id === 'cat-1' ? { id: 'cat-1' } : null;
  }
  return where?.id === FOREIGN_CATEGORY_ID
    ? { id: FOREIGN_CATEGORY_ID }
    : null;
}

function itemForWhere({ where }: LookupArgs = {}) {
  if (where?.category?.eventId === EVENT.id) {
    return where.id === 'item-1'
      ? { id: 'item-1', category: { eventId: EVENT.id } }
      : null;
  }
  return where?.id === FOREIGN_ITEM_ID
    ? { id: FOREIGN_ITEM_ID, category: { eventId: FOREIGN_EVENT_ID } }
    : null;
}

function vendorForWhere({ where }: LookupArgs = {}) {
  if (where?.eventId === EVENT.id) {
    return where.id === 'ven-1' ? { id: 'ven-1' } : null;
  }
  return where?.id === FOREIGN_VENDOR_ID ? { id: FOREIGN_VENDOR_ID } : null;
}

describe('organizer expenses actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockImplementation(eventForWhere);
    mocks.categoryFindFirst.mockImplementation(categoryForWhere);
    mocks.itemFindFirst.mockImplementation(itemForWhere);
    mocks.vendorFindFirst.mockImplementation(vendorForWhere);
    mocks.createCategory.mockResolvedValue({ id: 'cat-1' });
    mocks.updateCategory.mockResolvedValue({ id: 'cat-1' });
    mocks.deleteCategory.mockResolvedValue({ id: 'cat-1' });
    mocks.createItem.mockResolvedValue({ id: 'item-1' });
    mocks.updateItem.mockResolvedValue({ id: 'item-1' });
    mocks.deleteItem.mockResolvedValue({ id: 'item-1' });
  });

  it.each([
    [
      'createExpenseCategoryAction requireAdmin deny writes nothing',
      () => createExpenseCategoryAction(SLUG, EVENT.id, { name: 'Venue' }),
      () => mocks.createCategory,
    ],
    [
      'updateExpenseCategoryAction requireAdmin deny writes nothing',
      () => updateExpenseCategoryAction(SLUG, 'cat-1', { name: 'AV' }),
      () => mocks.updateCategory,
    ],
    [
      'deleteExpenseCategoryAction requireAdmin deny writes nothing',
      () => deleteExpenseCategoryAction(SLUG, 'cat-1'),
      () => mocks.deleteCategory,
    ],
    [
      'createExpenseItemAction requireAdmin deny writes nothing',
      () => createExpenseItemAction(SLUG, 'cat-1', ITEM),
      () => mocks.createItem,
    ],
    [
      'updateExpenseItemAction requireAdmin deny writes nothing',
      () => updateExpenseItemAction(SLUG, 'item-1', { paid: true }),
      () => mocks.updateItem,
    ],
    [
      'deleteExpenseItemAction requireAdmin deny writes nothing',
      () => deleteExpenseItemAction(SLUG, 'item-1'),
      () => mocks.deleteItem,
    ],
  ] as const)('%s', async (_title, run, write) => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await run();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Unauthorized/);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: SLUG,
    });
    expect(write()).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.categoryFindFirst).not.toHaveBeenCalled();
    expect(mocks.itemFindFirst).not.toHaveBeenCalled();
    expect(mocks.vendorFindFirst).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });

  it.each([
    ['createExpenseCategoryAction', () => createExpenseCategoryAction(SLUG, EVENT.id, { name: 'Venue' })],
    ['updateExpenseCategoryAction', () => updateExpenseCategoryAction(SLUG, 'cat-1', { name: 'AV' })],
    ['deleteExpenseCategoryAction', () => deleteExpenseCategoryAction(SLUG, 'cat-1')],
    ['createExpenseItemAction', () => createExpenseItemAction(SLUG, 'cat-1', ITEM)],
    ['updateExpenseItemAction', () => updateExpenseItemAction(SLUG, 'item-1', { paid: true })],
    ['deleteExpenseItemAction', () => deleteExpenseItemAction(SLUG, 'item-1')],
  ] as const)('%s calls requireEventPermission with the slug', async (_name, run) => {
    const result = await run();
    expect(result.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: SLUG,
    });
  });

  it('createExpenseCategoryAction rejects slug eventId mismatch without write', async () => {
    const result = await createExpenseCategoryAction(SLUG, 'other-evt', {
      name: 'Venue',
    });
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.createCategory).not.toHaveBeenCalled();
  });

  it.each([
    [
      'updateExpenseCategoryAction returns Event not found when slug misses',
      () => updateExpenseCategoryAction(SLUG, 'cat-1', { name: 'AV' }),
      () => mocks.updateCategory,
    ],
    [
      'deleteExpenseCategoryAction returns Event not found when slug misses',
      () => deleteExpenseCategoryAction(SLUG, 'cat-1'),
      () => mocks.deleteCategory,
    ],
    [
      'createExpenseItemAction returns Event not found when slug misses',
      () => createExpenseItemAction(SLUG, 'cat-1', ITEM),
      () => mocks.createItem,
    ],
    [
      'updateExpenseItemAction returns Event not found when slug misses',
      () => updateExpenseItemAction(SLUG, 'item-1', { paid: true }),
      () => mocks.updateItem,
    ],
    [
      'deleteExpenseItemAction returns Event not found when slug misses',
      () => deleteExpenseItemAction(SLUG, 'item-1'),
      () => mocks.deleteItem,
    ],
  ] as const)('%s', async (_title, run, write) => {
    mocks.eventFindUnique.mockResolvedValueOnce(null);
    expect(await run()).toEqual({
      success: false,
      error: 'Event not found',
    });
    expect(write()).not.toHaveBeenCalled();
  });

  it.each([
    [
      'updateExpenseCategoryAction rejects category from another event',
      () => updateExpenseCategoryAction(SLUG, 'cat-x', { name: 'AV' }),
      () => mocks.updateCategory,
    ],
    [
      'deleteExpenseCategoryAction rejects category from another event',
      () => deleteExpenseCategoryAction(SLUG, 'cat-x'),
      () => mocks.deleteCategory,
    ],
    [
      'createExpenseItemAction rejects category from another event',
      () => createExpenseItemAction(SLUG, 'cat-x', ITEM),
      () => mocks.createItem,
    ],
  ] as const)('%s', async (_title, run, write) => {
    expect(await run()).toEqual({
      success: false,
      error: 'Category not found for this event',
    });
    expect(write()).not.toHaveBeenCalled();
    expect(mocks.categoryFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FOREIGN_CATEGORY_ID, eventId: EVENT.id },
      })
    );
  });

  it.each([
    [
      'updateExpenseItemAction rejects item from another event',
      () => updateExpenseItemAction(SLUG, 'item-x', { paid: true }),
      () => mocks.updateItem,
    ],
    [
      'deleteExpenseItemAction rejects item from another event',
      () => deleteExpenseItemAction(SLUG, 'item-x'),
      () => mocks.deleteItem,
    ],
  ] as const)('%s', async (_title, run, write) => {
    expect(await run()).toEqual({
      success: false,
      error: 'Expense item not found for this event',
    });
    expect(write()).not.toHaveBeenCalled();
    expect(mocks.itemFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FOREIGN_ITEM_ID, category: { eventId: EVENT.id } },
      })
    );
  });

  it('createExpenseItemAction rejects vendor from another event', async () => {
    const result = await createExpenseItemAction(SLUG, 'cat-1', {
      ...ITEM,
      vendorId: FOREIGN_VENDOR_ID,
    });
    expect(result).toEqual({
      success: false,
      error: 'Vendor not found for this event',
    });
    expect(mocks.createItem).not.toHaveBeenCalled();
    expect(mocks.vendorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FOREIGN_VENDOR_ID, eventId: EVENT.id },
      })
    );
  });

  it('updateExpenseItemAction rejects vendor from another event', async () => {
    const result = await updateExpenseItemAction(SLUG, 'item-1', {
      vendorId: FOREIGN_VENDOR_ID,
    });
    expect(result).toEqual({
      success: false,
      error: 'Vendor not found for this event',
    });
    expect(mocks.updateItem).not.toHaveBeenCalled();
    expect(mocks.vendorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FOREIGN_VENDOR_ID, eventId: EVENT.id },
      })
    );
  });

  it('createExpenseCategoryAction persists name for the slug event', async () => {
    expect(
      await createExpenseCategoryAction(SLUG, EVENT.id, { name: 'Venue' })
    ).toEqual({ success: true });
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: SLUG } })
    );
    expect(mocks.createCategory).toHaveBeenCalledWith(EVENT.id, {
      displayOrder: 0,
      name: 'Venue',
    });
  });

  it('updateExpenseCategoryAction persists the patch after ownership check', async () => {
    expect(
      await updateExpenseCategoryAction(SLUG, 'cat-1', { name: 'AV' })
    ).toEqual({ success: true });
    expect(mocks.updateCategory).toHaveBeenCalledWith('cat-1', { name: 'AV' });
  });

  it('deleteExpenseCategoryAction deletes after ownership check', async () => {
    expect(await deleteExpenseCategoryAction(SLUG, 'cat-1')).toEqual({
      success: true,
    });
    expect(mocks.deleteCategory).toHaveBeenCalledWith('cat-1');
  });

  it('createExpenseItemAction persists item with coerced incurredOn and cleared vendor', async () => {
    const result = await createExpenseItemAction(SLUG, 'cat-1', {
      ...ITEM,
      vendorId: '',
    });
    expect(result).toEqual({ success: true });
    expect(mocks.createItem).toHaveBeenCalledWith(
      'cat-1',
      expect.objectContaining({
        description: 'Venue deposit',
        budgetedCents: 50000,
        vendorId: null,
        incurredOn: new Date('2026-09-01'),
        paid: false,
        displayOrder: 0,
      })
    );
  });

  it('updateExpenseItemAction persists paid flag after ownership check', async () => {
    expect(
      await updateExpenseItemAction(SLUG, 'item-1', { paid: true })
    ).toEqual({ success: true });
    expect(mocks.updateItem).toHaveBeenCalledWith(
      'item-1',
      expect.objectContaining({ paid: true })
    );
  });

  it('deleteExpenseItemAction deletes after ownership check', async () => {
    expect(await deleteExpenseItemAction(SLUG, 'item-1')).toEqual({
      success: true,
    });
    expect(mocks.deleteItem).toHaveBeenCalledWith('item-1');
  });
});
