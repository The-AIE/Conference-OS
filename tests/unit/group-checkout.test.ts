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
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({
              tax_behavior: "exclusive",
              product_data: expect.objectContaining({
                tax_code: "txcd_20030000",
              }),
            }),
          }),
        ],
      }),
      { idempotencyKey: "conference-os-group-group-order-1" },
    );
  });

  it("sends exclusive tax_behavior and the event-ticket tax code on price_data", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(pendingGroupOrder());
    mocks.sessionCreate.mockResolvedValue({
      id: "cs_group_new",
      url: "https://checkout.stripe.test/group-new",
    });
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 3 });

    await GET(checkoutRequest());

    const [params] = mocks.sessionCreate.mock.calls[0];
    expect(params.line_items[0].price_data.tax_behavior).toBe("exclusive");
    expect(params.line_items[0].price_data.product_data.tax_code).toBe(
      "txcd_20030000",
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

describe("Group Stripe checkout idempotency recovery (#1703)", () => {
  function stripeIdempotencyError() {
    return {
      type: "StripeIdempotencyError",
      rawType: "idempotency_error",
      raw: { type: "idempotency_error" },
    };
  }

  it("redirects to the twin-won session and does not retry create", async () => {
    mocks.groupOrderFindUnique
      .mockResolvedValueOnce(pendingGroupOrder())
      .mockResolvedValueOnce(
        pendingGroupOrder({ stripeCheckoutSessionId: "cs_group_twin" }),
      );
    mocks.sessionCreate.mockRejectedValueOnce(stripeIdempotencyError());
    mocks.sessionRetrieve.mockResolvedValue({
      id: "cs_group_twin",
      status: "open",
      payment_status: "unpaid",
      url: "https://checkout.stripe.test/group-twin",
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(
      "https://checkout.stripe.test/group-twin",
    );
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRetrieve).toHaveBeenCalledWith("cs_group_twin");
  });

  it("retries create once with a fresh key when nothing is linked", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(pendingGroupOrder());
    mocks.sessionCreate
      .mockRejectedValueOnce(stripeIdempotencyError())
      .mockResolvedValueOnce({
        id: "cs_group_retry",
        url: "https://checkout.stripe.test/group-retry",
      });
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 3 });

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(
      "https://checkout.stripe.test/group-retry",
    );
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(2);
    expect(mocks.sessionCreate.mock.calls[0][1]).toEqual({
      idempotencyKey: "conference-os-group-group-order-1",
    });
    const retryKey = mocks.sessionCreate.mock.calls[1][1].idempotencyKey;
    expect(retryKey).toMatch(/^conference-os-group-group-order-1-r\d+$/);
    expect(retryKey).not.toBe("conference-os-group-group-order-1");
    expect(mocks.sessionCreate.mock.calls[1][0]).toEqual(
      mocks.sessionCreate.mock.calls[0][0],
    );
  });

  it("returns the checkout error when the retry also fails", async () => {
    mocks.groupOrderFindUnique.mockResolvedValue(pendingGroupOrder());
    mocks.sessionCreate
      .mockRejectedValueOnce(stripeIdempotencyError())
      .mockRejectedValueOnce(new Error("retry failed"));

    const response = await GET(checkoutRequest());
    const location = response.headers.get("location") ?? "";

    expect(new URL(location).pathname).toBe(
      "/events/my-event/register/group",
    );
    expect(new URL(location).searchParams.get("error")).toMatch(
      /Could not start group checkout/i,
    );
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(2);
  });
});
