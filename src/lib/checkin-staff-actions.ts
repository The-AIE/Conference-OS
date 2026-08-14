'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared staff check-in server actions for admin organizers and the
 * onsite CHECKIN role kiosk (#5). Auth: requireCheckinOrAdmin — never
 * grants general organizer access by itself.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from '@/lib/db';
import { requireCheckinOrAdmin } from '@/lib/auth';
import { reconcileCheckInScan } from '@/lib/checkin-reconciliation';

const log = createLogger("lib-checkin-staff-actions");

export interface SearchResult {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatarUrl: string | null;
  ticketTypeName: string;
  status: string;
  checkInAt: Date | null;
  qrCode: string;
}

export interface CheckInStats {
  total: number;
  checkedIn: number;
  remaining: number;
  percentage: number;
}

export async function searchAttendees(
  eventId: string,
  query: string
): Promise<SearchResult[]> {
  await requireCheckinOrAdmin();

  if (!query.trim()) {
    return [];
  }

  const sanitizedQuery = query.trim().toLowerCase();

  try {
    // Select only kiosk columns — never full Registration rows on search (#449).
    const registrations = await prisma.registration.findMany({
      where: {
        eventId,
        OR: [
          { firstName: { contains: sanitizedQuery, mode: 'insensitive' } },
          { lastName: { contains: sanitizedQuery, mode: 'insensitive' } },
          { email: { contains: sanitizedQuery, mode: 'insensitive' } },
          { qrCode: { contains: sanitizedQuery, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        avatarUrl: true,
        status: true,
        checkInAt: true,
        qrCode: true,
        ticketType: {
          select: { name: true },
        },
      },
      take: 50,
      orderBy: { createdAt: 'desc' },
    });

    return registrations.map((reg) => ({
      id: reg.id,
      firstName: reg.firstName,
      lastName: reg.lastName,
      email: reg.email,
      avatarUrl: reg.avatarUrl,
      ticketTypeName: reg.ticketType.name,
      status: reg.status,
      checkInAt: reg.checkInAt,
      qrCode: reg.qrCode,
    }));
  } catch (error) {
    log.error('searchAttendees error:', error);
    throw new Error('Failed to search attendees');
  }
}

export async function checkInAttendee(
  eventId: string,
  registrationId: string
): Promise<void> {
  await requireCheckinOrAdmin();

  try {
    const result = await reconcileCheckInScan(eventId, {
      clientScanId: `staff-${registrationId}`,
      scannedAt: new Date().toISOString(),
      registrationId,
    });
    if (result.status !== 'checked_in' && result.status !== 'already_checked_in') {
      throw new Error(result.message);
    }
  } catch (error) {
    log.error('checkInAttendee error:', error);
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('Failed to check in attendee');
  }
}

export async function undoCheckIn(
  eventId: string,
  registrationId: string
): Promise<void> {
  await requireCheckinOrAdmin();

  try {
    const registration = await prisma.registration.findFirst({
      where: { id: registrationId, eventId },
      select: { status: true },
    });

    if (!registration) {
      throw new Error('Registration not found');
    }

    if (registration.status !== 'CHECKED_IN') {
      throw new Error('This attendee is not checked in');
    }

    const updated = await prisma.registration.updateMany({
      where: { id: registrationId, eventId, status: 'CHECKED_IN' },
      data: {
        checkInAt: null,
        status: 'CONFIRMED',
      },
    });
    if (updated.count !== 1) {
      throw new Error('Registration changed before the check-in could be undone');
    }
  } catch (error) {
    log.error('undoCheckIn error:', error);
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('Failed to undo check-in');
  }
}

export async function getCheckInStats(eventId: string): Promise<CheckInStats> {
  await requireCheckinOrAdmin();

  try {
    const [total, checkedIn] = await Promise.all([
      prisma.registration.count({
        where: {
          eventId,
          status: { not: 'CANCELLED' },
        },
      }),
      prisma.registration.count({
        where: {
          eventId,
          status: 'CHECKED_IN',
        },
      }),
    ]);

    const remaining = total - checkedIn;
    const percentage = total === 0 ? 0 : Math.round((checkedIn / total) * 100);

    return {
      total,
      checkedIn,
      remaining,
      percentage,
    };
  } catch (error) {
    log.error('getCheckInStats error:', error);
    throw new Error('Failed to get check-in stats');
  }
}

export async function lookupByQrCode(
  eventId: string,
  qrCode: string
): Promise<SearchResult | null> {
  await requireCheckinOrAdmin();

  if (!qrCode.trim()) {
    return null;
  }

  try {
    const registration = await prisma.registration.findFirst({
      where: { eventId, qrCode: qrCode.trim() },
      include: {
        ticketType: {
          select: { name: true },
        },
      },
    });

    if (!registration) {
      return null;
    }

    return {
      id: registration.id,
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      avatarUrl: registration.avatarUrl,
      ticketTypeName: registration.ticketType.name,
      status: registration.status,
      checkInAt: registration.checkInAt,
      qrCode: registration.qrCode,
    };
  } catch (error) {
    log.error('lookupByQrCode error:', error);
    throw new Error('Failed to lookup QR code');
  }
}
