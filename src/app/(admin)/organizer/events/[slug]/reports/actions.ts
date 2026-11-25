"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import type { Prisma, PromoterReportType } from "@prisma/client";
import crypto from "crypto";
import { requireEventPermission } from "@/lib/event-permission";

const log = createLogger("slug-reports-actions");

interface GenerateReportResult {
  success: boolean;
  reportId?: string;
  error?: string;
}

interface SendReportResult {
  success: boolean;
  error?: string;
}

interface RegistrationStats {
  total: number;
  checkedIn: number;
  byTicketType: Record<string, number>;
  byStatus: Record<string, number>;
}

interface ReportData {
  eventName: string;
  generatedDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  stats: RegistrationStats;
  ticketBreakdown: Array<{
    type: string;
    count: number;
    percentage: number;
  }>;
}

export async function generateReportAction(
  formData: FormData,
  eventSlug: string
): Promise<GenerateReportResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    const promoterName = formData.get("promoterName") as string | null;
    const promoterEmail = formData.get("promoterEmail") as string | null;
    const reportType = formData.get("reportType") as string | null;
    const period = formData.get("period") as string | null;

    // Validate required fields
    if (!promoterName || !promoterEmail || !reportType) {
      return {
        success: false,
        error: "Promoter name, email, and report type are required",
      };
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(promoterEmail)) {
      return {
        success: false,
        error: "Invalid email address format",
      };
    }

    // Fetch event
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: {
        id: true,
        name: true,
        startDate: true,
        endDate: true,
      },
    });

    if (!event) {
      return {
        success: false,
        error: "Event not found",
      };
    }

    // Determine period dates
    let periodStart: Date | null = null;
    let periodEnd: Date | null = null;

    if (period === "CUSTOM") {
      const customStart = formData.get("periodStart") as string | null;
      const customEnd = formData.get("periodEnd") as string | null;

      if (!customStart || !customEnd) {
        return {
          success: false,
          error: "Custom period requires start and end dates",
        };
      }

      periodStart = new Date(customStart);
      periodEnd = new Date(customEnd);

      if (isNaN(periodStart.getTime()) || isNaN(periodEnd.getTime())) {
        return {
          success: false,
          error: "Invalid date format",
        };
      }

      if (periodStart >= periodEnd) {
        return {
          success: false,
          error: "Start date must be before end date",
        };
      }
    } else {
      // Default to event period
      periodStart = event.startDate;
      periodEnd = event.endDate;
    }

    // Fetch registrations for the event within the period
    const registrations = await prisma.registration.findMany({
      where: {
        eventId: event.id,
        createdAt: {
          gte: periodStart,
          lte: periodEnd,
        },
      },
      select: {
        id: true,
        status: true,
        checkInAt: true,
        ticketType: {
          select: {
            name: true,
          },
        },
      },
    });

    // Calculate statistics
    const stats: RegistrationStats = {
      total: registrations.length,
      checkedIn: registrations.filter((r) => r.checkInAt !== null).length,
      byTicketType: {},
      byStatus: {},
    };

    // Aggregate by ticket type and status
    registrations.forEach((reg) => {
      const ticketName = reg.ticketType.name;
      stats.byTicketType[ticketName] =
        (stats.byTicketType[ticketName] || 0) + 1;

      stats.byStatus[reg.status] = (stats.byStatus[reg.status] || 0) + 1;
    });

    // Build ticket breakdown with percentages
    const ticketBreakdown = Object.entries(stats.byTicketType).map(
      ([type, count]) => ({
        type,
        count,
        percentage:
          stats.total > 0 ? Math.round((count / stats.total) * 100) : 0,
      })
    );

    // Generate report data
    const reportData: ReportData = {
      eventName: event.name,
      generatedDate: new Date().toISOString(),
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      stats,
      ticketBreakdown,
    };

    // Create PromoterReport record
    const report = await prisma.promoterReport.create({
      data: {
        eventId: event.id,
        promoterName,
        promoterEmail,
        reportType: reportType as PromoterReportType,
        periodStart,
        periodEnd,
        reportData: reportData as unknown as Prisma.InputJsonValue,
        token: crypto.randomBytes(32).toString("hex"),
      },
      select: {
        id: true,
      },
    });

    return {
      success: true,
      reportId: report.id,
    };
  } catch (error) {
    log.error("Failed to generate report:", error);
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to generate report",
    };
  }
}

export async function sendReportAction(
  reportId: string,
  eventSlug: string
): Promise<SendReportResult> {
  try {
    const adminId = await requireEventPermission("event:manage", { eventSlug }).catch(() => null);
    if (!adminId) {
      return { success: false, error: "Unauthorized" };
    }

    // Fetch the report
    const report = await prisma.promoterReport.findUnique({
      where: { id: reportId },
      select: {
        id: true,
        promoterEmail: true,
        promoterName: true,
        token: true,
        event: {
          select: {
            slug: true,
            name: true,
          },
        },
      },
    });

    if (!report) {
      return {
        success: false,
        error: "Report not found",
      };
    }

    if (report.event.slug !== eventSlug) {
      return {
        success: false,
        error: "Report does not belong to this event",
      };
    }

    // Email delivery is NOT wired to a provider yet. Do not set `sentAt` or
    // return success — that would falsely tell the organizer the report was
    // delivered (it was not). Organizers share reports via the Copy Link
    // action, which uses the correct public route `/reports/{token}`.
    // When email is wired (Resend), build the link as
    // `${process.env.NEXT_PUBLIC_APP_URL}/reports/${report.token}` and only
    // set `sentAt` after a confirmed successful send. See #299.
    return {
      success: false,
      error:
        'Email delivery isn’t configured yet. Use “Copy Link” to share this report.',
    };
  } catch (error) {
    log.error("Failed to send report:", error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to send report",
    };
  }
}
