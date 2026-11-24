'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import * as expenses from '@/lib/services/expenses';

const log = createLogger("slug-expenses-actions");

interface ActionResult {
  success: boolean;
  error?: string;
}

function fail(error: unknown): ActionResult {
  log.error('Expense action failed:', error);
  return {
    success: false,
    error: error instanceof Error ? error.message : 'Something went wrong',
  };
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/expenses`);
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
}

/** Ensure category belongs to the slug's event. */
async function assertCategoryInEvent(categoryId: string, eventId: string) {
  const category = await prisma.expenseCategory.findFirst({
    where: { id: categoryId, eventId },
    select: { id: true },
  });
  return category != null;
}

/** Ensure item's category belongs to the slug's event. Returns eventId or null. */
async function resolveItemEvent(itemId: string, eventId: string) {
  const item = await prisma.expenseItem.findFirst({
    where: { id: itemId, category: { eventId } },
    select: { id: true, category: { select: { eventId: true } } },
  });
  return item;
}

/**
 * When vendorId is set, ensure it belongs to the same event.
 * Empty string is treated as clear (null).
 */
async function normalizeVendorId(
  eventId: string,
  vendorId: string | null | undefined
): Promise<{ ok: true; vendorId?: string | null } | { ok: false; error: string }> {
  if (vendorId === undefined) return { ok: true };
  if (vendorId === null || vendorId === '') {
    return { ok: true, vendorId: null };
  }
  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, eventId },
    select: { id: true },
  });
  if (!vendor) {
    return { ok: false, error: 'Vendor not found for this event' };
  }
  return { ok: true, vendorId: vendor.id };
}

// ─── Categories ───────────────────────────────────────────

export interface ExpenseCategoryFormInput {
  name: string;
  description?: string | null;
  displayOrder?: number;
}

export async function createExpenseCategoryAction(
  slug: string,
  eventId: string,
  input: ExpenseCategoryFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await expenses.createExpenseCategory(event.id, { displayOrder: 0, ...input });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function updateExpenseCategoryAction(
  slug: string,
  categoryId: string,
  input: Partial<ExpenseCategoryFormInput>
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!(await assertCategoryInEvent(categoryId, event.id))) {
      return { success: false, error: 'Category not found for this event' };
    }
    await expenses.updateExpenseCategory(categoryId, input);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteExpenseCategoryAction(
  slug: string,
  categoryId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!(await assertCategoryInEvent(categoryId, event.id))) {
      return { success: false, error: 'Category not found for this event' };
    }
    await expenses.deleteExpenseCategory(categoryId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

// ─── Line items ───────────────────────────────────────────

export interface ExpenseItemFormInput {
  description: string;
  vendor?: string | null;
  vendorId?: string | null;
  budgetedCents?: number;
  actualCents?: number | null;
  paid?: boolean;
  incurredOn?: string | null; // ISO date from the form; service coerces
  notes?: string | null;
  displayOrder?: number;
}

export async function createExpenseItemAction(
  slug: string,
  categoryId: string,
  input: ExpenseItemFormInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (!(await assertCategoryInEvent(categoryId, event.id))) {
      return { success: false, error: 'Category not found for this event' };
    }

    const vendorCheck = await normalizeVendorId(event.id, input.vendorId);
    if (!vendorCheck.ok) return { success: false, error: vendorCheck.error };

    await expenses.createExpenseItem(categoryId, {
      budgetedCents: 0,
      paid: false,
      displayOrder: 0,
      ...input,
      vendorId: vendorCheck.vendorId,
      incurredOn: input.incurredOn ? new Date(input.incurredOn) : null,
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function updateExpenseItemAction(
  slug: string,
  itemId: string,
  input: Partial<ExpenseItemFormInput>
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const item = await resolveItemEvent(itemId, event.id);
    if (!item) {
      return { success: false, error: 'Expense item not found for this event' };
    }

    const vendorCheck = await normalizeVendorId(event.id, input.vendorId);
    if (!vendorCheck.ok) return { success: false, error: vendorCheck.error };

    const { incurredOn, vendorId: _ignored, ...rest } = input;
    await expenses.updateExpenseItem(itemId, {
      ...rest,
      ...(input.vendorId !== undefined ? { vendorId: vendorCheck.vendorId } : {}),
      ...(incurredOn === undefined
        ? {}
        : { incurredOn: incurredOn ? new Date(incurredOn) : null }),
    });
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}

export async function deleteExpenseItemAction(
  slug: string,
  itemId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const item = await resolveItemEvent(itemId, event.id);
    if (!item) {
      return { success: false, error: 'Expense item not found for this event' };
    }
    await expenses.deleteExpenseItem(itemId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}
