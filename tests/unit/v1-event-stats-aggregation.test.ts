/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  validateApiKey: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationCount: vi.fn(),
  registrationGroupBy: vi.fn(),
  scholarshipFindMany: vi.fn(),
  scholarshipGroupBy: vi.fn(),
  cfpFindMany: vi.fn(),
  cfpGroupBy: vi.fn(),
}));

vi.mock("@/lib/api-auth", async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- preserve response helpers in route test
  const original = await importOriginal<typeof import("@/lib/api-auth")>();
  return { ...original, validateApiKey: mocks.validateApiKey };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    registration: {
      findMany: mocks.registrationFindMany,
      count: mocks.registrationCount,
      groupBy: mocks.registrationGroupBy,
    },
    scholarshipApplication: {
      findMany: mocks.scholarshipFindMany,
      groupBy: mocks.scholarshipGroupBy,
    },
    cfpSubmission: {
      findMany: mocks.cfpFindMany,
      groupBy: mocks.cfpGroupBy,
    },
  },
}));

import { GET } from "@/app/api/v1/events/[slug]/stats/route";

const FIXED_NOW = new Date("2026-08-28T15:30:00.000Z");

function statsRequest() {
  return new NextRequest("http://localhost/api/v1/events/cosmic/stats", {
    headers: { authorization: "Bearer account-key" },
  });
}

function getStats() {
  return GET(statsRequest(), {
    params: Promise.resolve({ slug: "cosmic" }),
  });
}

describe("v1 event stats bounded aggregation (#1611)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);

    mocks.validateApiKey.mockResolvedValue({
      keyId: "key-1",
      eventId: null,
      scopes: ["events:read"],
      mcpRole: null,
    });
    mocks.eventFindUnique.mockImplementation(
      async (query: { where: { slug?: string; id?: string } }) => {
        if (query.where.slug) {
          return { id: "event-1", name: "Cosmic Conference" };
        }
        return {
          venue: {
            rooms: [
              {
                id: "room-1",
                name: "Main Stage",
                capacity: 500,
                softCapacity: 450,
              },
            ],
          },
        };
      }
    );
    mocks.ticketTypeFindMany.mockResolvedValue([
      {
        id: "ticket-general",
        name: "General admission",
        price: 10_000,
        quantity: 100,
        sold: 60,
      },
      {
        id: "ticket-vip",
        name: "VIP",
        price: 25_000,
        quantity: 20,
        sold: 5,
      },
    ]);
    mocks.registrationCount.mockImplementation(
      async (query: { where: { checkInAt?: unknown } }) =>
        query.where.checkInAt ? 3 : 4
    );
    mocks.registrationGroupBy.mockImplementation(
      async (query: { by: string[] }) =>
        query.by[0] === "status"
          ? [
              { status: "CONFIRMED", _count: { id: 5 } },
              { status: "CHECKED_IN", _count: { id: 3 } },
              { status: "PENDING", _count: { id: 2 } },
              { status: "CANCELLED", _count: { id: 1 } },
            ]
          : [
              { ticketTypeId: "ticket-general", _count: { id: 8 } },
              { ticketTypeId: "ticket-vip", _count: { id: 3 } },
            ]
    );
    mocks.scholarshipGroupBy.mockResolvedValue([
      { status: "PENDING", _count: { id: 1 } },
      { status: "APPROVED", _count: { id: 2 } },
      { status: "CODE_SENT", _count: { id: 1 } },
      { status: "REGISTERED", _count: { id: 1 } },
      { status: "DENIED", _count: { id: 1 } },
    ]);
    mocks.cfpGroupBy.mockResolvedValue([
      { status: "SUBMITTED", _count: { id: 2 } },
      { status: "UNDER_REVIEW", _count: { id: 1 } },
      { status: "ACCEPTED", _count: { id: 3 } },
      { status: "DECLINED", _count: { id: 1 } },
      { status: "CONFIRMED", _count: { id: 2 } },
      { status: "WAITLISTED", _count: { id: 4 } },
      { status: "WITHDRAWN", _count: { id: 1 } },
      { status: "NO_SHOW", _count: { id: 2 } },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the response contract while bounding totals by aggregate cardinality", async () => {
    const response = await getStats();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      data: {
        eventId: "event-1",
        eventName: "Cosmic Conference",
        registrationCount: 11,
        revenue: {
          paidRegistrations: 4,
          estimatedRevenue: 725_000,
        },
        scholarshipFunnel: {
          total: 6,
          approved: 4,
          pending: 1,
          denied: 1,
        },
        cfpStats: {
          total: 16,
          submitted: 2,
          underReview: 1,
          accepted: 3,
          declined: 1,
          confirmed: 2,
        },
        checkInRate: "27.27%",
        checkedInCount: 3,
        registrationsByStatus: {
          CONFIRMED: 5,
          CHECKED_IN: 3,
          PENDING: 2,
          CANCELLED: 1,
        },
        registrationsByTicketType: {
          "General admission": 8,
          VIP: 3,
        },
        roomCapacities: [
          {
            roomId: "room-1",
            name: "Main Stage",
            capacity: 500,
            softCapacity: 450,
          },
        ],
        ticketStats: [
          {
            ticketTypeId: "ticket-general",
            name: "General admission",
            price: 10_000,
            quantity: 100,
            sold: 60,
            remaining: 40,
            percentSold: "60.00",
          },
          {
            ticketTypeId: "ticket-vip",
            name: "VIP",
            price: 25_000,
            quantity: 20,
            sold: 5,
            remaining: 15,
            percentSold: "25.00",
          },
        ],
        timestamp: FIXED_NOW.toISOString(),
      },
      meta: null,
      error: null,
    });

    expect(mocks.validateApiKey).toHaveBeenCalledWith(
      expect.any(NextRequest),
      "events:read"
    );
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.scholarshipFindMany).not.toHaveBeenCalled();
    expect(mocks.cfpFindMany).not.toHaveBeenCalled();
  });

  it("keeps all aggregate queries event-scoped and the stats batch at eight queries", async () => {
    const response = await getStats();

    expect(response.status).toBe(200);
    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: {
        eventId: "event-1",
        stripePaymentId: { not: null },
        NOT: { stripePaymentId: "" },
      },
    });
    expect(mocks.registrationCount).toHaveBeenCalledWith({
      where: {
        eventId: "event-1",
        checkInAt: { not: null },
      },
    });
    expect(mocks.scholarshipGroupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: { eventId: "event-1" },
      _count: { id: true },
    });
    expect(mocks.cfpGroupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: { eventId: "event-1" },
      _count: { id: true },
    });

    const statsQueryCount =
      mocks.registrationCount.mock.calls.length +
      mocks.registrationGroupBy.mock.calls.length +
      mocks.scholarshipGroupBy.mock.calls.length +
      mocks.cfpGroupBy.mock.calls.length +
      mocks.ticketTypeFindMany.mock.calls.length +
      (mocks.eventFindUnique.mock.calls.length - 1);
    expect(statsQueryCount).toBe(8);
  });
});
