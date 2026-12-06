'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep organizer check-in actions as local wrappers around @/lib/checkin-staff-actions so the
 * CHECKIN kiosk shares authorized mutations. Redeclare each action locally because Next.js does not
 * reliably expose server actions through re-export syntax.
 */

import { requireEventCheckinAccess } from '@/lib/checkin-access';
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
  await requireEventCheckinAccess(eventId);
  return searchAttendeesImpl(eventId, query);
}

export async function checkInAttendee(
  eventId: string,
  registrationId: string
): Promise<void> {
  await requireEventCheckinAccess(eventId);
  return checkInAttendeeImpl(eventId, registrationId);
}

export async function undoCheckIn(
  eventId: string,
  registrationId: string
): Promise<void> {
  await requireEventCheckinAccess(eventId);
  return undoCheckInImpl(eventId, registrationId);
}

export async function getCheckInStats(eventId: string): Promise<CheckInStats> {
  await requireEventCheckinAccess(eventId);
  return getCheckInStatsImpl(eventId);
}

export async function lookupByQrCode(
  eventId: string,
  qrCode: string
): Promise<SearchResult | null> {
  await requireEventCheckinAccess(eventId);
  return lookupByQrCodeImpl(eventId, qrCode);
}
