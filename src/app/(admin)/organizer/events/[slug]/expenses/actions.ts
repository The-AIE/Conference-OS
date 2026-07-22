'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdmin } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import * as expenses from '@/lib/services/expenses';

interface ActionResult {
  success: boolean;
  error?: string;
}

function fail(error: unknown): ActionResult {
  console.error('Expense action failed:', error);
  return {
    success: false,
    error: error instanceof Error ? error.message : 'Something went wrong',
  };
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/expenses`);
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
    await requireAdmin();
    await expenses.createExpenseCategory(eventId, { displayOrder: 0, ...input });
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
    await requireAdmin();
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
    await requireAdmin();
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
    await requireAdmin();
    await expenses.createExpenseItem(categoryId, {
      budgetedCents: 0,
      paid: false,
      displayOrder: 0,
      ...input,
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
    await requireAdmin();
    const { incurredOn, ...rest } = input;
    await expenses.updateExpenseItem(itemId, {
      ...rest,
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
    await requireAdmin();
    await expenses.deleteExpenseItem(itemId);
    refresh(slug);
    return { success: true };
  } catch (error) {
    return fail(error);
  }
}
