/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export type ScheduleVisibilityState = 'DRAFT' | 'PUBLISHED' | null | undefined;

/**
 * Events created before the schedule gate have a null state. Keeping those
 * public avoids hiding an already-live schedule when the additive schema lands.
 */
export function isSchedulePublished(status: ScheduleVisibilityState) {
  return status !== 'DRAFT';
}

export function effectiveScheduleStatus(status: ScheduleVisibilityState) {
  return isSchedulePublished(status) ? 'PUBLISHED' : 'DRAFT';
}

/** Prisma equivalent of isSchedulePublished for persisted schedule states. */
export const publishedScheduleWhere = { OR: [{ scheduleStatus: null }, { scheduleStatus: 'PUBLISHED' as const }] };
