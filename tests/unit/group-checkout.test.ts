/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  groupOrderFindUnique: vi.fn(),
  groupOrderUpdate: vi.fn(),
  groupOrderUpdateMany: vi.fn(),
  registrationUpdateMany: vi.fn(),
  transaction: vi.fn(),
  sessionCreate: vi.fn(),
  sessionRetrieve: vi.fn(),
  sessionExpire: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    groupOrder: {
      findUnique: mocks.groupOrderFindUnique,
      update: mocks.groupOrderUpdate,
      updateMany: mocks.groupOrderUpdateMany,
    },
    registration: {
      updateMany: mocks.registrationUpdateMany,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock("@/lib/stripe", () => ({
  stripe: {
    checkout: {
      sessions: {
        create: mocks.sessionCreate,
        retrieve: mocks.sessionRetrieve,
        expire: mocks.sessionExpire,
      },
    },
  },
}));

import { GET } from "@/app/api/checkout/group/route";

const originalStripeKey = process.env.STRIPE_SECRET_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_SECRET_KEY = "sk_test_group";
});

afterEach(() => {
  process.env.STRIPE_SECRET_KEY = originalStripeKey;
});

function checkoutRequest() {
  return new NextRequest(
    "http://localhost:3000/api/checkout/group?order=tok_group_1&eventSlug=my-event",
  );
}

function pendingGroupOrder(
  overrides: Partial<{
    paymentStatus: string;
    status: string;
    stripeCheckoutSessionId: string | null;
  }> = {},
) {
  return {
    id: "group-order-1",
    eventId: "event-1",
    accessToken: "tok_group_1",
    paymentMethod: "STRIPE",
    paymentStatus: overrides.paymentStatus ?? "UNPAID",
    status: overrides.status ?? "PENDING",
    stripeCheckoutSessionId:
      overrides.stripeCheckoutSessionId === undefined
        ? null
        : overrides.stripeCheckoutSessionId,
    purchaserEmail: "buyer@example.com",
    quantity: 3,
    unitPriceCents: 10000,
    currency: "usd",
    event: { slug: "my-event", demoMode: false },
    ticketType: { name: "Team Pass" },
    seats: [
      {
        registration: {
          inventoryExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          status: "PENDING",
        },
      },
      {
        registration: {
          inventoryExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          status: "PENDING",
        },
      },
      {
        registration: {
          inventoryExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          status: "PENDING",
        },
      },
    ],
  };
}

describe("Group Stripe checkout", () => {
  it("redirects to the order page when DB already marks the order PAID", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(
      pendingGroupOrder({ paymentStatus: "PAID", status: "ACTIVE" }),
    );

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/events/my-event/register/group?order=tok_group_1",
    );
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it("reuses an already-linked open session", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(
      pendingGroupOrder({ stripeCheckoutSessionId: "cs_group_open" }),
    );
    mocks.sessionRetrieve.mockResolvedValue({
      id: "cs_group_open",
      status: "open",
      payment_status: "unpaid",
      url: "https://checkout.stripe.test/group-open",
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(
      "https://checkout.stripe.test/group-open",
    );
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it("redirects to the order page when Stripe session is already complete+paid (webhook lag)", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(
      pendingGroupOrder({
        paymentStatus: "UNPAID",
        status: "PENDING",
        stripeCheckoutSessionId: "cs_group_paid",
      }),
    );
    mocks.sessionRetrieve.mockResolvedValue({
      id: "cs_group_paid",
      status: "complete",
      payment_status: "paid",
      url: "https://checkout.stripe.test/group-paid",
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/events/my-event/register/group?order=tok_group_1",
    );
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.groupOrderUpdateMany).not.toHaveBeenCalled();
  });

  it("creates an idempotent session when none is linked yet", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(pendingGroupOrder());
    mocks.sessionCreate.mockResolvedValue({
      id: "cs_group_new",
      url: "https://checkout.stripe.test/group-new",
    });
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 3 });

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(
      "https://checkout.stripe.test/group-new",
    );
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        automatic_tax: { enabled: true },
        metadata: {
          groupOrderId: "group-order-1",
          eventId: "event-1",
        },
      }),
      { idempotencyKey: "conference-os-group-group-order-1" },
    );
  });

  it("refuses a demoMode paid group order before creating a Stripe Checkout Session (#1425)", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue({
      ...pendingGroupOrder(),
      amountCents: 30000,
      unitPriceCents: 10000,
      event: { slug: "my-event", demoMode: true },
    });

    const response = await GET(checkoutRequest());

    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
    const location = response.headers.get("location") ?? "";
    expect(location).toContain("/events/my-event/register/group");
    expect(decodeURIComponent(location)).toMatch(/Demo Mode/i);
  });
});
