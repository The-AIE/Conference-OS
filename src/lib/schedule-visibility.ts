/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
