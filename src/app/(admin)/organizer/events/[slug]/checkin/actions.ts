'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';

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
  await requireAdmin();

  if (!query.trim()) {
    return [];
  }

  const sanitizedQuery = query.trim().toLowerCase();

  try {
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
      include: {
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
    console.error('searchAttendees error:', error);
    throw new Error('Failed to search attendees');
  }
}

export async function checkInAttendee(registrationId: string): Promise<void> {
  await requireAdmin();

  try {
    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
      select: { status: true },
    });

    if (!registration) {
      throw new Error('Registration not found');
    }

    if (registration.status === 'CANCELLED') {
      throw new Error('Cannot check in a cancelled registration');
    }

    if (registration.status === 'CHECKED_IN') {
      throw new Error('This attendee is already checked in');
    }

    await prisma.registration.update({
      where: { id: registrationId },
      data: {
        checkInAt: new Date(),
        status: 'CHECKED_IN',
      },
    });
  } catch (error) {
    console.error('checkInAttendee error:', error);
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('Failed to check in attendee');
  }
}

export async function undoCheckIn(registrationId: string): Promise<void> {
  await requireAdmin();

  try {
    const registration = await prisma.registration.findUnique({
      where: { id: registrationId },
      select: { status: true },
    });

    if (!registration) {
      throw new Error('Registration not found');
    }

    if (registration.status !== 'CHECKED_IN') {
      throw new Error('This attendee is not checked in');
    }

    await prisma.registration.update({
      where: { id: registrationId },
      data: {
        checkInAt: null,
        status: 'CONFIRMED',
      },
    });
  } catch (error) {
    console.error('undoCheckIn error:', error);
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('Failed to undo check-in');
  }
}

export async function getCheckInStats(eventId: string): Promise<CheckInStats> {
  await requireAdmin();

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
    console.error('getCheckInStats error:', error);
    throw new Error('Failed to get check-in stats');
  }
}

export async function lookupByQrCode(qrCode: string): Promise<SearchResult | null> {
  await requireAdmin();

  if (!qrCode.trim()) {
    return null;
  }

  try {
    const registration = await prisma.registration.findUnique({
      where: { qrCode: qrCode.trim() },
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
    console.error('lookupByQrCode error:', error);
    throw new Error('Failed to lookup QR code');
  }
}
