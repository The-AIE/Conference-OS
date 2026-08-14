'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import { Prisma } from '@prisma/client';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { parseBadgeCriteria, seedDefaultBadges } from '@/lib/badges';

const log = createLogger("admin-badges-actions");

export type BadgeInput = {
  key: string;
  name: string;
  description?: string | null;
  iconUrl?: string | null;
  /** JSON string or object: {minKarma?:number, role?:string} */
  criteria?: unknown;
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

function parseCriteriaInput(raw: unknown):
  | {
      ok: true;
      value: Prisma.InputJsonValue | typeof Prisma.JsonNull;
    }
  | { ok: false; error: string } {
  if (raw == null || raw === '') {
    return { ok: true, value: Prisma.JsonNull };
  }

  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: Prisma.JsonNull };
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, error: 'Criteria must be valid JSON' };
    }
  }

  const criteria = parseBadgeCriteria(parsed);
  if (!criteria) {
    return {
      ok: false,
      error: 'Criteria must include minKarma (number) and/or role (string)',
    };
  }
  return { ok: true, value: criteria as Prisma.InputJsonValue };
}

export async function createBadge(input: BadgeInput): Promise<ActionResult> {
  try {
    await requireAdmin();
    const key = normalizeKey(input.key ?? '');
    const name = (input.name ?? '').trim().slice(0, 120);
    if (!key) return { success: false, error: 'Key is required' };
    if (!name) return { success: false, error: 'Name is required' };

    const criteria = parseCriteriaInput(input.criteria);
    if (!criteria.ok) return { success: false, error: criteria.error };

    const created = await prisma.badge.create({
      data: {
        key,
        name,
        description: input.description?.trim() || null,
        iconUrl: input.iconUrl?.trim() || null,
        criteria: criteria.value,
        isActive: input.isActive !== false,
      },
      select: { id: true },
    });
    revalidatePath('/organizer/admin/badges');
    return { success: true, id: created.id };
  } catch (err) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    ) {
      return { success: false, error: 'A badge with that key already exists' };
    }
    log.error('createBadge failed:', err);
    return { success: false, error: 'Failed to create badge' };
  }
}

export async function updateBadge(
  id: string,
  input: Partial<BadgeInput>
): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!id?.trim()) return { success: false, error: 'Missing badge id' };

    const data: {
      name?: string;
      description?: string | null;
      iconUrl?: string | null;
      criteria?: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      isActive?: boolean;
    } = {};

    if (input.name !== undefined) {
      const name = input.name.trim().slice(0, 120);
      if (!name) return { success: false, error: 'Name is required' };
      data.name = name;
    }
    if (input.description !== undefined) {
      data.description = input.description?.trim() || null;
    }
    if (input.iconUrl !== undefined) {
      data.iconUrl = input.iconUrl?.trim() || null;
    }
    if (input.criteria !== undefined) {
      const criteria = parseCriteriaInput(input.criteria);
      if (!criteria.ok) return { success: false, error: criteria.error };
      data.criteria = criteria.value;
    }
    if (input.isActive !== undefined) {
      data.isActive = Boolean(input.isActive);
    }

    await prisma.badge.update({ where: { id }, data });
    revalidatePath('/organizer/admin/badges');
    return { success: true, id };
  } catch (err) {
    log.error('updateBadge failed:', err);
    return { success: false, error: 'Failed to update badge' };
  }
}

export async function deleteBadge(id: string): Promise<ActionResult> {
  try {
    await requireAdmin();
    if (!id?.trim()) return { success: false, error: 'Missing badge id' };
    // UserBadge rows cascade via schema onDelete.
    await prisma.badge.delete({ where: { id } });
    revalidatePath('/organizer/admin/badges');
    return { success: true, id };
  } catch (err) {
    log.error('deleteBadge failed:', err);
    return { success: false, error: 'Failed to delete badge' };
  }
}

export async function ensureDefaultBadges(): Promise<ActionResult> {
  try {
    await requireAdmin();
    await seedDefaultBadges();
    revalidatePath('/organizer/admin/badges');
    return { success: true };
  } catch (err) {
    log.error('ensureDefaultBadges failed:', err);
    return { success: false, error: 'Failed to seed default badges' };
  }
}
