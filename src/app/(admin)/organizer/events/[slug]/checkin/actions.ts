'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Backward-compatible server-action entry for the organizer check-in
 * route. Implementation lives in `@/lib/checkin-staff-actions` so the
 * CHECKIN-role kiosk can share the same auth-gated mutations (#5).
 *
 * Note: Next.js does not reliably re-export server actions via
 * `export { … } from`; each function is re-declared as a local action.
 */

import {
  searchAttendees as searchAttendeesImpl,
  checkInAttendee as checkInAttendeeImpl,
  undoCheckIn as undoCheckInImpl,
  getCheckInStats as getCheckInStatsImpl,
  lookupByQrCode as lookupByQrCodeImpl,
  type SearchResult,
  type CheckInStats,
} from '@/lib/checkin-staff-actions';

export type { SearchResult, CheckInStats };

export async function searchAttendees(
  eventId: string,
  query: string
): Promise<SearchResult[]> {
  return searchAttendeesImpl(eventId, query);
}

export async function checkInAttendee(
  eventId: string,
  registrationId: string
): Promise<void> {
  return checkInAttendeeImpl(eventId, registrationId);
}

export async function undoCheckIn(
  eventId: string,
  registrationId: string
): Promise<void> {
  return undoCheckInImpl(eventId, registrationId);
}

export async function getCheckInStats(eventId: string): Promise<CheckInStats> {
  return getCheckInStatsImpl(eventId);
}

export async function lookupByQrCode(
  eventId: string,
  qrCode: string
): Promise<SearchResult | null> {
  return lookupByQrCodeImpl(eventId, qrCode);
}
