/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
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
  refundCreate: vi.fn(),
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
    refunds: { create: mocks.refundCreate },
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
  mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 }); mocks.transaction.mockImplementation(async work => typeof work === 'function' ? work({
    groupOrder: { updateMany: mocks.groupOrderUpdateMany },
    registration: { updateMany: mocks.registrationUpdateMany },
  }) : Promise.all(work));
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
          createdAt: new Date(),
          inventoryExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          status: "PENDING",
        },
      },
      {
        registration: {
          createdAt: new Date(),
          inventoryExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          status: "PENDING",
        },
      },
      {
        registration: {
          createdAt: new Date(),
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
    expect(mocks.sessionCreate.mock.calls[0][0]).not.toHaveProperty("payment_method_types");
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        allowed_payment_method_types: ["card"],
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

describe("Group Stripe checkout concurrent session link (#1905)", () => {
  const sharedSession = {
    id: "cs_shared",
    url: "https://checkout.stripe.test/group-shared",
  };

  function stubGroupOrderLoad(
    initial: unknown,
    refetch: unknown | Error | undefined,
  ) {
    mocks.groupOrderFindUnique.mockImplementation(
      async (args: { select?: unknown } = {}) => {
        if (args.select) {
          if (refetch instanceof Error) throw refetch;
          return refetch;
        }
        return initial;
      },
    );
  }

  function losingCasRequest(refetch: unknown | Error) {
    stubGroupOrderLoad(pendingGroupOrder(), refetch);
    mocks.sessionCreate.mockResolvedValue(sharedSession);
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 0 });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 3 });
    mocks.sessionExpire.mockResolvedValue({});
  }

  it("redirects the identical-session loser and does not expire the shared session", async () => {
    losingCasRequest({
      stripeCheckoutSessionId: "cs_shared",
      status: "PENDING",
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get("location")).toBe(sharedSession.url);
    expect(mocks.sessionExpire).not.toHaveBeenCalled();
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.any(Object),
      { idempotencyKey: "conference-os-group-group-order-1" },
    );
  });

  it("expires only the losing request's own session when a different session is stored", async () => {
    losingCasRequest({
      stripeCheckoutSessionId: "cs_other",
      status: "PENDING",
    });

    const response = await GET(checkoutRequest());
    const location = response.headers.get("location") ?? "";

    expect(new URL(location).pathname).toBe(
      "/events/my-event/register/group",
    );
    expect(new URL(location).searchParams.get("error")).toBe(
      "Group order changed while checkout opened",
    );
    expect(mocks.sessionExpire).toHaveBeenCalledTimes(1);
    expect(mocks.sessionExpire).toHaveBeenCalledWith("cs_shared");
    expect(mocks.sessionExpire).not.toHaveBeenCalledWith("cs_other");
    expect(response.headers.get("location")).not.toBe(sharedSession.url);
  });

  it("fails closed without expiring when the stored session matches but the order is no longer PENDING", async () => {
    losingCasRequest({
      stripeCheckoutSessionId: "cs_shared",
      status: "EXPIRED",
    });

    const response = await GET(checkoutRequest());
    const location = response.headers.get("location") ?? "";

    expect(new URL(location).pathname).toBe(
      "/events/my-event/register/group",
    );
    expect(new URL(location).searchParams.get("error")).toBe(
      "Group order changed while checkout opened",
    );
    expect(mocks.sessionExpire).not.toHaveBeenCalled();
    expect(response.headers.get("location")).not.toBe(sharedSession.url);
  });

  it("fails closed without expiring when the re-fetch throws", async () => {
    losingCasRequest(new Error("group order re-fetch failed"));

    const response = await GET(checkoutRequest());
    const location = response.headers.get("location") ?? "";

    expect(new URL(location).pathname).toBe(
      "/events/my-event/register/group",
    );
    expect(new URL(location).searchParams.get("error")).toMatch(
      /Could not start group checkout/i,
    );
    expect(mocks.sessionExpire).not.toHaveBeenCalled();
    expect(response.headers.get("location")).not.toBe(sharedSession.url);
  });

  it("CAS where clause matches a null or already-linked identical session", async () => {
    stubGroupOrderLoad(pendingGroupOrder(), undefined);
    mocks.sessionCreate.mockResolvedValue({
      id: "cs_cas_where",
      url: "https://checkout.stripe.test/group-cas-where",
    });
    mocks.groupOrderUpdateMany.mockResolvedValue({ count: 1 });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 3 });

    await GET(checkoutRequest());

    expect(mocks.groupOrderUpdateMany).toHaveBeenCalledTimes(1);
    const updateArg = mocks.groupOrderUpdateMany.mock.calls[0][0];
    expect(updateArg.where.OR).toEqual(
      expect.arrayContaining([
        { stripeCheckoutSessionId: null },
        { stripeCheckoutSessionId: "cs_cas_where" },
      ]),
    );
    expect(updateArg.where.OR).toHaveLength(2);
    expect(updateArg.where.id).toBe("group-order-1");
    expect(updateArg.where.status).toBe("PENDING");
  });
});
it("rejects a legacy group checkout past the one-hour ceiling (#524)", async () => {
  const order = pendingGroupOrder(); for (const seat of order.seats) {
    seat.registration.createdAt = new Date(Date.now() - 60 * 60 * 1000); seat.registration.inventoryExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); }
  mocks.groupOrderFindUnique.mockResolvedValue(order); const response = await GET(checkoutRequest());
  expect(new URL(response.headers.get("location")!).searchParams.get("error")).toBe("The group seat hold expired; create a new order"); expect(mocks.sessionCreate).not.toHaveBeenCalled();
  expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
    where: { groupSeat: { groupOrderId: order.id }, status: "PENDING" }, data: { status: "CANCELLED" }, }); });
it('reopens a live group checkout in the last thirty minutes without releasing seats (#524)', async () => {
  const order = pendingGroupOrder({ stripeCheckoutSessionId: 'cs_live' }); for (const seat of order.seats) seat.registration.createdAt = new Date(Date.now() - 40 * 60 * 1000);
  mocks.groupOrderFindUnique.mockResolvedValue(order);
  mocks.sessionRetrieve.mockResolvedValue({ status: 'open', url: 'https://checkout.stripe.com/live' });
  const response = await GET(checkoutRequest());
  expect(response.headers.get('location')).toBe('https://checkout.stripe.com/live');
  expect(mocks.registrationUpdateMany).not.toHaveBeenCalled(); expect(mocks.groupOrderUpdate).not.toHaveBeenCalled(); });
it('refuses a too-short new checkout without cancelling a valid hold (#524)', async () => {
  const order = pendingGroupOrder(); for (const seat of order.seats) seat.registration.createdAt = new Date(Date.now() - 40 * 60 * 1000); mocks.groupOrderFindUnique.mockResolvedValue(order);
  const response = await GET(checkoutRequest());
  expect(decodeURIComponent(response.headers.get('location')!)).toContain('Too little time remains to open a new card checkout. Your seats remain held until the hold expires.');
  expect(mocks.registrationUpdateMany).not.toHaveBeenCalled(); expect(mocks.groupOrderUpdate).not.toHaveBeenCalled(); expect(mocks.sessionCreate).not.toHaveBeenCalled();
});

it('expires an open Stripe session when the group hold has actually expired (#524)', async () => {
  const order = pendingGroupOrder({ stripeCheckoutSessionId: 'cs_old' });
  for (const seat of order.seats) seat.registration.createdAt = new Date(0);
  mocks.groupOrderFindUnique.mockResolvedValue(order);
  mocks.sessionRetrieve.mockResolvedValue({ status: 'open' });
  mocks.sessionExpire.mockResolvedValue({});
  expect(new URL((await GET(checkoutRequest())).headers.get('location')!).searchParams.get('error')).toBe('The group seat hold expired; create a new order');
  expect(mocks.sessionExpire).toHaveBeenCalledWith('cs_old');
});
it('does not cancel seats when payment wins the checkout-expiry race (#524)', async () => {
  const order = pendingGroupOrder();
  for (const seat of order.seats) seat.registration.createdAt = new Date(0);
  mocks.groupOrderFindUnique.mockResolvedValue(order);
  mocks.groupOrderUpdateMany.mockResolvedValue({ count: 0 });
  await GET(checkoutRequest());
  expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
});


it.each([30 * 60_000 - 1, 30 * 60_000, 30 * 60_000 + 1, 60 * 60_000 - 1, 60 * 60_000, 60 * 60_000 + 1])('respects the hold boundary on a cancel-url repeat click at %i ms (#524)', async age => {
  vi.useFakeTimers();
  try {
    const start = new Date('2026-12-01T12:00:00Z');
    vi.setSystemTime(start.getTime() + age);
    const order = pendingGroupOrder({ stripeCheckoutSessionId: 'cs_boundary' });
    for (const seat of order.seats) { seat.registration.createdAt = start; seat.registration.inventoryExpiresAt = new Date(start.getTime() + 3600_000); }
    mocks.groupOrderFindUnique.mockResolvedValue(order);
    mocks.sessionRetrieve.mockResolvedValue({ status: 'open', url: 'https://checkout.stripe.test/boundary' });
    mocks.sessionExpire.mockResolvedValue({ status: 'expired' });
    const response = await GET(checkoutRequest());
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    if (age < 3600_000) {
      expect(response.headers.get('location')).toBe('https://checkout.stripe.test/boundary');
      expect(mocks.groupOrderUpdateMany).not.toHaveBeenCalled();
      expect(mocks.sessionExpire).not.toHaveBeenCalled();
    } else {
      expect(mocks.sessionExpire).toHaveBeenCalledWith('cs_boundary');
      expect(mocks.groupOrderUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'EXPIRED', paymentStatus: 'EXPIRED' } }));
    }
  } finally { vi.useRealTimers(); }
});
it('rechecks the deadline after retrieving a live session (#524)', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    const order = pendingGroupOrder({ stripeCheckoutSessionId: 'cs_slow' });
    for (const seat of order.seats) seat.registration.createdAt = new Date(Date.now() - 3600_000 + 1);
    mocks.groupOrderFindUnique.mockResolvedValue(order);
    mocks.sessionRetrieve.mockImplementation(async () => { vi.advanceTimersByTime(2); return { status: 'open', url: 'https://checkout.stripe.test/slow' }; });
    mocks.sessionExpire.mockResolvedValue({ status: 'expired' });
    expect(new URL((await GET(checkoutRequest())).headers.get('location')!).searchParams.get('error')).toBe('The group seat hold expired; create a new order');
    expect(mocks.sessionExpire).toHaveBeenCalledWith('cs_slow');
  } finally { vi.useRealTimers(); }
});
it.each([-1, 0, 1])('never submits a new session near Stripe minimum at offset %i (#524)', async offset => {
  const order = pendingGroupOrder();
  for (const seat of order.seats) seat.registration.createdAt = new Date(Date.now() - 30 * 60_000 + offset);
  mocks.groupOrderFindUnique.mockResolvedValue(order);
  await GET(checkoutRequest());
  expect(mocks.sessionCreate).not.toHaveBeenCalled();
  expect(mocks.groupOrderUpdateMany).not.toHaveBeenCalled();
});

it.each([31, 32])('pins documented new-session threshold at %i minutes (#524)', async minutes => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
  try {
    expect(readFileSync('docs/user/organizer.md', 'utf8')).toContain('A new group checkout requires at least 32 minutes remaining; an already-open session remains usable until its checkout expiry.');
    const order = pendingGroupOrder();
    for (const seat of order.seats) seat.registration.inventoryExpiresAt = new Date(Date.now() + minutes * 60_000);
    mocks.groupOrderFindUnique.mockResolvedValue(order);
    mocks.sessionCreate.mockResolvedValue({ id: 'cs_threshold', url: 'https://checkout.stripe.com/threshold' });
    const response = await GET(checkoutRequest());
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(minutes === 32 ? 1 : 0);
    if (minutes === 32) expect(mocks.sessionCreate).toHaveBeenCalledWith(expect.objectContaining({ line_items: [expect.objectContaining({ price_data: expect.objectContaining({ unit_amount: 10000 }), quantity: 3 })] }), expect.anything());
    expect(response.status).toBe(307);
    if (minutes === 31) expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
    else expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({ where: { groupSeat: { groupOrderId: order.id }, status: 'PENDING' }, data: { stripeCheckoutSessionId: 'cs_threshold' } });
  } finally { vi.useRealTimers(); }
});

it.each(['PENDING', 'EXPIRED'])('recovers payment between lookup and expiry from %s without repeating checkout (#524)', async status => {
  const order = pendingGroupOrder({ status, paymentStatus: status, stripeCheckoutSessionId: 'cs_race' });
  for (const seat of order.seats) seat.registration.inventoryExpiresAt = new Date(0);
  const before = structuredClone(order);
  mocks.groupOrderFindUnique.mockResolvedValue(order);
  mocks.sessionRetrieve.mockResolvedValueOnce({ status: 'open', payment_status: 'unpaid' }).mockResolvedValue({ status: 'complete', payment_status: 'paid' });
  mocks.sessionExpire.mockRejectedValue(new Error('Session already completed'));
  for (let retry = 0; retry < 2; retry++) {
    const response = await GET(checkoutRequest());
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('http://localhost:3000/events/my-event/register/group?order=tok_group_1');
  }
  expect(mocks.sessionRetrieve.mock.calls).toEqual([['cs_race'], ['cs_race'], ['cs_race']]);
  expect(mocks.sessionExpire.mock.calls).toEqual([['cs_race']]);
  expect(order).toEqual(before);
  expect(mocks.groupOrderUpdateMany).not.toHaveBeenCalled(); expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  expect(mocks.sessionCreate).not.toHaveBeenCalled(); expect(mocks.refundCreate).not.toHaveBeenCalled();
});
it.each(['settled', 'unpaid', 'unavailable', 'refunded', 'relinked'])('rechecks local settlement after expiry fails: %s (#524)', async scenario => {
  const order = pendingGroupOrder({ paymentStatus: 'PENDING', stripeCheckoutSessionId: 'cs_race' });
  for (const seat of order.seats) seat.registration.inventoryExpiresAt = new Date(0);
  const current = { ...order, ...(scenario === 'settled' ? { status: 'ACTIVE', paymentStatus: 'PAID' } : scenario === 'refunded' ? { status: 'CANCELLED', paymentStatus: 'REFUNDED' } : scenario === 'relinked' ? { stripeCheckoutSessionId: 'cs_other' } : {}) };
  mocks.groupOrderFindUnique.mockResolvedValueOnce(order).mockResolvedValue(current);
  mocks.sessionRetrieve.mockResolvedValueOnce({ status: 'open', payment_status: 'unpaid' });
  if (scenario === 'unavailable' || scenario === 'settled') mocks.sessionRetrieve.mockRejectedValue(new Error('Unavailable'));
  else mocks.sessionRetrieve.mockResolvedValue({ status: 'complete', payment_status: scenario === 'unpaid' ? 'unpaid' : 'paid' });
  mocks.sessionExpire.mockRejectedValue(new Error('Session not expirable'));
  const response = await GET(checkoutRequest()), location = new URL(response.headers.get('location')!);
  expect(response.status).toBe(307);
  expect(location.searchParams.get('order')).toBe(scenario === 'settled' ? order.accessToken : null);
  expect(location.searchParams.get('error')).toBe(scenario === 'settled' ? null : 'Could not start group checkout');
  expect(mocks.sessionRetrieve.mock.calls).toEqual([['cs_race'], ['cs_race']]); expect(mocks.sessionExpire.mock.calls).toEqual([['cs_race']]);
  expect(mocks.groupOrderFindUnique).toHaveBeenCalledTimes(2);
  expect(mocks.groupOrderUpdateMany).not.toHaveBeenCalled(); expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  expect(mocks.sessionCreate).not.toHaveBeenCalled(); expect(mocks.refundCreate).not.toHaveBeenCalled();
});
