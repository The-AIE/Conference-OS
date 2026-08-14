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
      registrations,
      scholarships,
      sessions,
      venue,
      ticketTypes,
      registrationsByStatus,
      registrationsByTicketType,
      checkedInCount,
    ] = await Promise.all([
      prisma.registration.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          stripePaymentId: true,
        },
      }),
      prisma.scholarshipApplication.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          status: true,
        },
      }),
      prisma.cfpSubmission.findMany({
        where: { eventId: event.id },
        select: {
          id: true,
          status: true,
        },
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
    const totalRegistrations = registrations.length;
    const totalRevenue = registrations.filter((r) => r.stripePaymentId).length;

    const scholarshipStats = {
      total: scholarships.length,
      approved:
        scholarships.filter((s) => s.status === "APPROVED").length +
        scholarships.filter((s) => s.status === "CODE_SENT").length +
        scholarships.filter((s) => s.status === "REGISTERED").length,
      pending: scholarships.filter((s) => s.status === "PENDING").length,
      denied: scholarships.filter((s) => s.status === "DENIED").length,
    };

    const cfpStats = {
      total: sessions.length,
      submitted: sessions.filter((s) => s.status === "SUBMITTED").length,
      underReview: sessions.filter((s) => s.status === "UNDER_REVIEW").length,
      accepted: sessions.filter((s) => s.status === "ACCEPTED").length,
      declined: sessions.filter((s) => s.status === "DECLINED").length,
      confirmed: sessions.filter((s) => s.status === "CONFIRMED").length,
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
        paidRegistrations: totalRevenue,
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
