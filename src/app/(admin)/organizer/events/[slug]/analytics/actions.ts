'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { prisma } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';

export interface AnalyticsData {
  totalRegistrations: number;
  confirmedRegistrations: number;
  checkedInRegistrations: number;
  cancelledRegistrations: number;
  registrationsByTicketType: Record<string, number>;
  registrationsByStatus: Record<string, number>;
  registrationTimeline: Array<{ date: string; count: number }>;
  checkInRate: number;
  /** Real ESP sync counts from Registration.espSynced — never fabricated. */
  espSyncedCount: number;
  espPendingCount: number;
  /** Total CFP submissions for the event. */
  cfpSubmissionCount: number;
  /** Total scholarship applications for the event. */
  scholarshipApplicationCount: number;
}

export async function getAnalyticsData(eventId: string): Promise<AnalyticsData> {
  await requireAdmin();

  try {
    // Get all registrations for the event
    const [registrations, cfpSubmissionCount, scholarshipApplicationCount] =
      await Promise.all([
        prisma.registration.findMany({
          where: { eventId },
          select: {
            status: true,
            createdAt: true,
            checkInAt: true,
            espSynced: true,
            ticketType: { select: { name: true } },
          },
        }),
        prisma.cfpSubmission.count({ where: { eventId } }),
        prisma.scholarshipApplication.count({ where: { eventId } }),
      ]);

    // Calculate status counts
    const statusCounts: Record<string, number> = {};
    registrations.forEach((reg) => {
      statusCounts[reg.status] = (statusCounts[reg.status] || 0) + 1;
    });

    // Calculate ticket type breakdown
    const ticketTypeCounts: Record<string, number> = {};
    registrations.forEach((reg) => {
      const ticketName = reg.ticketType.name;
      ticketTypeCounts[ticketName] = (ticketTypeCounts[ticketName] || 0) + 1;
    });

    // Build registration timeline (group by date)
    const timelineMap = new Map<string, number>();
    registrations.forEach((reg) => {
      const dateStr = reg.createdAt.toISOString().split('T')[0];
      timelineMap.set(dateStr, (timelineMap.get(dateStr) || 0) + 1);
    });

    const timeline = Array.from(timelineMap.entries())
      .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
      .map(([date, count]) => ({ date, count }));

    // Calculate totals
    const totalRegistrations = registrations.length;
    const confirmedRegistrations = statusCounts['CONFIRMED'] || 0;
    const checkedInRegistrations = statusCounts['CHECKED_IN'] || 0;
    const cancelledRegistrations = statusCounts['CANCELLED'] || 0;
    const checkInRate = totalRegistrations === 0 ? 0 : Math.round((checkedInRegistrations / totalRegistrations) * 100);
    const espSyncedCount = registrations.filter((r) => r.espSynced).length;
    const espPendingCount = totalRegistrations - espSyncedCount;

    return {
      totalRegistrations,
      confirmedRegistrations,
      checkedInRegistrations,
      cancelledRegistrations,
      registrationsByTicketType: ticketTypeCounts,
      registrationsByStatus: statusCounts,
      registrationTimeline: timeline,
      checkInRate,
      espSyncedCount,
      espPendingCount,
      cfpSubmissionCount,
      scholarshipApplicationCount,
    };
  } catch (error) {
    console.error('getAnalyticsData error:', error);
    throw new Error('Failed to get analytics data');
  }
}
