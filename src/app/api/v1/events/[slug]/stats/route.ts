/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createLogger } from "@/lib/logger";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { validateApiKey, apiResponse, apiError } from "@/lib/api-auth";
import { isNextControlFlowError } from "@/lib/api-validation";

const log = createLogger("slug-stats-route");

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await validateApiKey(request, "events:read");
    if (auth instanceof Response) return auth;
    const { slug } = await params;
    const event = await prisma.event.findUnique({
      where: { slug },
      select: { id: true, name: true },
    });

    if (!event) {
      return apiError("Event not found", 404);
    }
    if (auth.eventId !== null && auth.eventId !== event.id) {
      return apiError("API key is not authorized for this event", 403);
    }

    // Fetch all stats in parallel
    const [
      paidRegistrationCount,
      scholarshipsByStatus,
      cfpByStatus,
      venue,
      ticketTypes,
      registrationsByStatus,
      registrationsByTicketType,
      checkedInCount,
    ] = await Promise.all([
      prisma.registration.count({
        where: {
          eventId: event.id,
          stripePaymentId: { not: null },
          NOT: { stripePaymentId: "" },
        },
      }),
      prisma.scholarshipApplication.groupBy({
        by: ["status"],
        where: { eventId: event.id },
        _count: { id: true },
      }),
      prisma.cfpSubmission.groupBy({
        by: ["status"],
        where: { eventId: event.id },
        _count: { id: true },
      }),
      prisma.event.findUnique({
        where: { id: event.id },
        select: {
          venue: {
            select: {
              rooms: {
                select: {
                  id: true,
                  name: true,
                  capacity: true,
                  softCapacity: true,
                },
              },
            },
          },
        },
      }),
      prisma.ticketType.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          name: true,
          price: true,
          quantity: true,
          sold: true,
        },
      }),
      prisma.registration.groupBy({
        by: ["status"],
        where: { eventId: event.id },
        _count: { id: true },
      }),
      prisma.registration.groupBy({
        by: ["ticketTypeId"],
        where: { eventId: event.id },
        _count: { id: true },
      }),
      prisma.registration.count({
        where: {
          eventId: event.id,
          checkInAt: { not: null },
        },
      }),
    ]);

    // Calculate stats
    const totalRegistrations = registrationsByStatus.reduce(
      (total, row) => total + row._count.id,
      0
    );
    const scholarshipCounts = new Map(
      scholarshipsByStatus.map((row) => [row.status, row._count.id])
    );
    const cfpCounts = new Map(
      cfpByStatus.map((row) => [row.status, row._count.id])
    );

    const scholarshipStats = {
      total: scholarshipsByStatus.reduce(
        (total, row) => total + row._count.id,
        0
      ),
      approved:
        (scholarshipCounts.get("APPROVED") ?? 0) +
        (scholarshipCounts.get("CODE_SENT") ?? 0) +
        (scholarshipCounts.get("REGISTERED") ?? 0),
      pending: scholarshipCounts.get("PENDING") ?? 0,
      denied: scholarshipCounts.get("DENIED") ?? 0,
    };

    const cfpStats = {
      total: cfpByStatus.reduce(
        (total, row) => total + row._count.id,
        0
      ),
      submitted: cfpCounts.get("SUBMITTED") ?? 0,
      underReview: cfpCounts.get("UNDER_REVIEW") ?? 0,
      accepted: cfpCounts.get("ACCEPTED") ?? 0,
      declined: cfpCounts.get("DECLINED") ?? 0,
      confirmed: cfpCounts.get("CONFIRMED") ?? 0,
    };

    const checkInRate =
      totalRegistrations > 0
        ? ((checkedInCount / totalRegistrations) * 100).toFixed(2)
        : "0.00";

    const roomCapacities = (venue?.venue?.rooms || []).map((room) => ({
      roomId: room.id,
      name: room.name,
      capacity: room.capacity,
      softCapacity: room.softCapacity,
    }));

    const ticketStats = ticketTypes.map((t) => ({
      ticketTypeId: t.id,
      name: t.name,
      price: t.price,
      quantity: t.quantity,
      sold: t.sold,
      remaining: t.quantity - t.sold,
      percentSold:
        t.quantity > 0 ? ((t.sold / t.quantity) * 100).toFixed(2) : "0.00",
    }));

    return apiResponse({
      eventId: event.id,
      eventName: event.name,
      registrationCount: totalRegistrations,
      revenue: {
        paidRegistrations: paidRegistrationCount,
        estimatedRevenue: ticketStats.reduce((sum, t) => sum + t.price * t.sold, 0),
      },
      scholarshipFunnel: scholarshipStats,
      cfpStats: cfpStats,
      checkInRate: `${checkInRate}%`,
      checkedInCount: checkedInCount,
      registrationsByStatus: Object.fromEntries(
        registrationsByStatus.map((r) => [r.status, r._count.id])
      ),
      registrationsByTicketType: Object.fromEntries(
        registrationsByTicketType.map((r) => [
          ticketTypes.find((t) => t.id === r.ticketTypeId)?.name || r.ticketTypeId,
          r._count.id,
        ])
      ),
      roomCapacities: roomCapacities,
      ticketStats: ticketStats,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    log.error("GET /api/v1/events/[slug]/stats error:", error);
    return apiError("Failed to fetch event stats", 500);
  }
}
