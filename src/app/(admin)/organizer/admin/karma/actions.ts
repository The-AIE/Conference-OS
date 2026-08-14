'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { seedDefaultKarmaActivities } from '@/lib/karma';

const log = createLogger("admin-karma-actions");

export type KarmaActivityInput = {
  key: string;
  label: string;
  points: number;
  description?: string | null;
  isActive?: boolean;
};

export type ActionResult =
  | { success: true; id?: string }
  | { success: false; error: string };

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

function parsePoints(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < 0 || n > 100_000) return null;
  return n;
}

export async function createKarmaActivity(
  input: KarmaActivityInput
): Promise<ActionResult> {
  try {
    await requireAdmin();
    const key = normalizeKey(input.key ?? '');
    const label = (input.label ?? '').trim().slice(0, 120);
    const points = parsePoints(input.points);
    if (!key) return { success: false, error: 'Key is required' };
    if (!label) return { success: false, error: 'Label is required' };
    if (points == null) {
      return { success: false, error: 'Points must be a whole number 0–100000' };
    }

    const created = await prisma.karmaActivity.create({
      data: {
        key,
        label,
        points,
        description: input.description?.trim() || null,
        isActive: input.isActive !== false,
      },
      select: { id: true },
    });
    revalidatePath('/organizer/admin/karma');
    return { success: true, id: created.id };
  } catch (err) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    ) {
      return { success: false, error: 'An activity with that key already exists' };
    }
    log.error('createKarmaActivity failed:', err);
    return { success: false, error: 'Failed to create activity' };
  }
}

export async function updateKarmaActivity(
  id: string,
  input: Partial<KarmaActivityInput> & { isActive?: boolean }
): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!id?.trim()) return { success: false, error: 'Missing activity id' };

    const data: {
      label?: string;
      points?: number;
      description?: string | null;
      isActive?: boolean;
    } = {};

    if (input.label !== undefined) {
      const label = input.label.trim().slice(0, 120);
      if (!label) return { success: false, error: 'Label is required' };
      data.label = label;
    }
    if (input.points !== undefined) {
      const points = parsePoints(input.points);
      if (points == null) {
        return {
          success: false,
          error: 'Points must be a whole number 0–100000',
        };
      }
      data.points = points;
    }
    if (input.description !== undefined) {
      data.description = input.description?.trim() || null;
    }
    if (input.isActive !== undefined) {
      data.isActive = Boolean(input.isActive);
    }

    await prisma.karmaActivity.update({
      where: { id },
      data,
    });
    revalidatePath('/organizer/admin/karma');
    return { success: true, id };
  } catch (err) {
    log.error('updateKarmaActivity failed:', err);
    return { success: false, error: 'Failed to update activity' };
  }
}

export async function deleteKarmaActivity(id: string): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!id?.trim()) return { success: false, error: 'Missing activity id' };
    await prisma.karmaActivity.delete({ where: { id } });
    revalidatePath('/organizer/admin/karma');
    return { success: true, id };
  } catch (err) {
    log.error('deleteKarmaActivity failed:', err);
    return { success: false, error: 'Failed to delete activity' };
  }
}

export async function ensureDefaultKarmaActivities(): Promise<ActionResult> {
  try {
    await requireAdmin();
    await seedDefaultKarmaActivities();
    revalidatePath('/organizer/admin/karma');
    return { success: true };
  } catch (err) {
    log.error('ensureDefaultKarmaActivities failed:', err);
    return { success: false, error: 'Failed to seed default activities' };
  }
}
