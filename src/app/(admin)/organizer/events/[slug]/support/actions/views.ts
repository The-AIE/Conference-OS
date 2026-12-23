'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { safeAuditWrite } from '@/lib/services/audited-write';
import {
  isPrismaSerializationConflict,
  SERIALIZABLE_CONFLICT,
  withSerializableRetry,
} from '@/lib/prisma-retry';
import {
  log,
  refreshSupport,
  resolveEvent,
  type SupportActionResult,
} from './_shared';

/** Bound saved views per event and owner. */
const SUPPORT_SAVED_VIEW_MAX_PER_OWNER = 25;
/** Reject filters or sorting whose serialized JSON exceeds approximately 10KB. */
const SUPPORT_SAVED_VIEW_MAX_JSON_BYTES = 10 * 1024;

function supportSavedViewJsonByteLength(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value ?? null)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Optional string fields only — rejects objects/arrays that would crash the desk. */
function isPlainStringRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function savedViewFiltersShapeOk(raw: unknown): boolean {
  if (!isPlainStringRecord(raw)) return false;
  for (const key of [
    'queue',
    'status',
    'assignee',
    'tag',
    'snoozed',
    'priority',
    'sla',
  ] as const) {
    if (!(key in raw) || raw[key] == null) continue;
    if (typeof raw[key] !== 'string') return false;
  }
  return true;
}

function savedViewSortShapeOk(raw: unknown): boolean {
  if (!isPlainStringRecord(raw)) return false;
  if ('field' in raw && raw.field != null && typeof raw.field !== 'string') {
    return false;
  }
  if ('dir' in raw && raw.dir != null && typeof raw.dir !== 'string') {
    return false;
  }
  return true;
}

export async function saveSupportViewAction(
  slug: string,
  input: {
    name: string;
    filtersJson: Record<string, unknown>;
    sortJson: Record<string, unknown>;
    shared?: boolean;
  }
): Promise<SupportActionResult> {
  try {
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    const name = (input.name ?? '').trim().slice(0, 80);
    if (!name) return { success: false, error: 'Name required' };

    if (!savedViewFiltersShapeOk(input.filtersJson ?? {})) {
      return { success: false, error: 'Invalid filters shape' };
    }
    if (!savedViewSortShapeOk(input.sortJson ?? {})) {
      return { success: false, error: 'Invalid sort shape' };
    }

    const filtersBytes = supportSavedViewJsonByteLength(input.filtersJson);
    const sortBytes = supportSavedViewJsonByteLength(input.sortJson);
    if (
      filtersBytes > SUPPORT_SAVED_VIEW_MAX_JSON_BYTES ||
      sortBytes > SUPPORT_SAVED_VIEW_MAX_JSON_BYTES
    ) {
      return {
        success: false,
        error: 'Saved view filters/sort exceed the 10KB size limit',
      };
    }

    // Retry the count, insert, and required audit together so neither write survives a failed attempt.
    // Prisma's PostgreSQL adapter can expose a driver conflict when COMMIT fails.
    const outcome = await withSerializableRetry(async (tx) => {
      const existingCount = await tx.supportSavedView.count({
        where: { eventId: event.id, ownerClerkId: clerkUserId },
      });
      if (existingCount >= SUPPORT_SAVED_VIEW_MAX_PER_OWNER) {
        return { limited: true as const };
      }
      const view = await tx.supportSavedView.create({
        data: {
          eventId: event.id,
          ownerClerkId: clerkUserId,
          name,
          filtersJson: input.filtersJson as Prisma.InputJsonValue,
          sortJson: input.sortJson as Prisma.InputJsonValue,
          shared: Boolean(input.shared),
        },
        select: { id: true },
      });
      await safeAuditWrite(() => tx.auditLog.create({
        data: {
          actorType: 'HUMAN',
          actorId: clerkUserId,
          action: 'support.saved_view.create',
          entityType: 'SupportSavedView',
          entityId: view.id,
          diff: { eventId: event.id, shared: Boolean(input.shared) },
        },
      }));
      return { limited: false as const, id: view.id };
    }, { classifier: 'driver' }).catch((error: unknown) => {
      if (isPrismaSerializationConflict(error, 'driver')) return { conflict: true as const };
      throw error;
    });
    if ('conflict' in outcome) {
      return {
        success: false,
        code: SERIALIZABLE_CONFLICT.code,
        error: 'Saved view could not be created because another change was in progress. Try again.',
      };
    }
    if (outcome.limited) {
      return {
        success: false,
        error: `Limit of ${SUPPORT_SAVED_VIEW_MAX_PER_OWNER} saved views per event reached`,
      };
    }
    refreshSupport(slug);
    return {
      success: true,
      id: outcome.id,
      message: `Saved view “${name}”`,
    };
  } catch {
    // Database diagnostics can contain private input; retain only the fixed failure marker.
    log.error('saveSupportViewAction failed:');
    return { success: false, error: 'Failed to save view' };
  }
}

export async function deleteSupportViewAction(
  slug: string,
  viewId: string
): Promise<SupportActionResult> {
  try {
    const clerkUserId = await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEvent(slug);
    if (!event) return { success: false, error: 'Event not found' };
    // Use shared only for visibility; deletion still requires ownership.
    const result = await prisma.supportSavedView.deleteMany({
      where: {
        id: viewId,
        eventId: event.id,
        ownerClerkId: clerkUserId,
      },
    });
    if (result.count === 0) {
      return {
        success: false,
        error: 'View not found or you are not the owner',
      };
    }
    refreshSupport(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteSupportViewAction failed:', error);
    return { success: false, error: 'Failed to delete view' };
  }
}
