/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { applyDiscountCents } from '@/lib/ticket-price';

const mocks = vi.hoisted(() => ({
  registrationFindUnique: vi.fn(),
  registrationUpdateMany: vi.fn(),
  sessionCreate: vi.fn(),
  sessionRetrieve: vi.fn(),
  sessionExpire: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    registration: {
      findUnique: mocks.registrationFindUnique,
      updateMany: mocks.registrationUpdateMany,
    },
  },
}));

vi.mock('@/lib/stripe', () => ({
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

import { GET } from '@/app/api/checkout/route';

const originalStripeKey = process.env.STRIPE_SECRET_KEY;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_SECRET_KEY = 'sk_test_inventory';
});

afterEach(() => {
  process.env.STRIPE_SECRET_KEY = originalStripeKey;
});

function checkoutRequest() {
  return new NextRequest(
    'http://localhost:3000/api/checkout?registrationId=registration-1&eventSlug=my-event'
  );
}

const DEFAULT_TICKET_PRICE_CENTS = 29900;

type DiscountFixture = {
  discountPercent: number | null;
  discountAmount: number | null;
} | null;

function pendingRegistration(
  overrides: {
    status?: string;
    demoMode?: boolean | null;
    stripeCheckoutSessionId?: string | null;
    price?: number;
    discountCode?: DiscountFixture;
  } = {}
) {
  return {
    id: 'registration-1',
    eventId: 'event-1',
    email: 'ada@example.com',
    status: overrides.status ?? 'PENDING',
    createdAt: new Date('2026-07-19T04:00:00.000Z'),
    inventoryExpiresAt: new Date(Date.now() + 45 * 60 * 1000),
    stripeCheckoutSessionId:
      overrides.stripeCheckoutSessionId === undefined
        ? null
        : overrides.stripeCheckoutSessionId,
    event: { slug: 'my-event', demoMode: overrides.demoMode },
    ticketType: {
      name: 'General Admission',
      description: 'Conference pass',
      price: overrides.price ?? DEFAULT_TICKET_PRICE_CENTS,
    },
    discountCode: overrides.discountCode ?? null,
  };
}

/**
 * Assert the Stripe Checkout Session was created charging exactly
 * `expectedUnitAmount` integer cents on its single line item (#1329). The
 * charged `unit_amount` is the money-path's charge authority; pinning it here
 * guards that the checkout route keeps routing price through
 * `applyDiscountCents` and never drifts from the quote/receipt value.
 */
function stripeIdempotencyError() {
  return {
    type: 'StripeIdempotencyError',
    rawType: 'idempotency_error',
    raw: { type: 'idempotency_error' },
  };
}

function expectSessionUnitAmount(expectedUnitAmount: number) {
  expect(mocks.sessionCreate).toHaveBeenCalledWith(
    expect.objectContaining({
      line_items: [
        expect.objectContaining({
          price_data: expect.objectContaining({
            currency: 'usd',
            unit_amount: expectedUnitAmount,
            tax_behavior: 'exclusive',
            product_data: expect.objectContaining({
              tax_code: 'txcd_20030000',
            }),
          }),
          quantity: 1,
        }),
      ],
    }),
    expect.anything()
  );
}

async function expectCheckoutSessionCreated(
  expectedUnitAmount: number = DEFAULT_TICKET_PRICE_CENTS
) {
  mocks.sessionCreate.mockResolvedValue({
    id: 'cs_test_1',
    url: 'https://checkout.stripe.test/session-1',
  });
  mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

  const response = await GET(checkoutRequest());

  expect(response.headers.get('location')).toBe(
    'https://checkout.stripe.test/session-1'
  );
  expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
  // #1329: every session-creation path asserts the charged unit_amount.
  expectSessionUnitAmount(expectedUnitAmount);
}

describe('Stripe checkout inventory handoff', () => {
  it('creates one fixed-expiry, metadata-complete idempotent session', async () => {
    mocks.registrationFindUnique.mockResolvedValue(pendingRegistration());
    mocks.sessionCreate.mockResolvedValue({
      id: 'cs_test_1',
      url: 'https://checkout.stripe.test/session-1',
    });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await GET(checkoutRequest());

    expect(response.headers.get('location')).toBe(
      'https://checkout.stripe.test/session-1'
    );
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        automatic_tax: { enabled: true },
        metadata: {
          registrationId: 'registration-1',
          eventId: 'event-1',
        },
        payment_intent_data: {
          metadata: {
            registrationId: 'registration-1',
            eventId: 'event-1',
          },
        },
        expires_at: expect.any(Number),
      }),
      { idempotencyKey: 'conference-os-registration-registration-1' }
    );
    // #1329: pin the charged unit_amount — full sticker price, no discount.
    expectSessionUnitAmount(DEFAULT_TICKET_PRICE_CENTS);
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { stripeCheckoutSessionId: 'cs_test_1' },
      })
    );
  });

  it('sends exclusive tax_behavior and the event-ticket tax code on price_data', async () => {
    mocks.registrationFindUnique.mockResolvedValue(pendingRegistration());
    mocks.sessionCreate.mockResolvedValue({
      id: 'cs_test_1',
      url: 'https://checkout.stripe.test/session-1',
    });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    await GET(checkoutRequest());

    const [params] = mocks.sessionCreate.mock.calls[0];
    expect(params.line_items[0].price_data.tax_behavior).toBe('exclusive');
    expect(params.line_items[0].price_data.product_data.tax_code).toBe(
      'txcd_20030000'
    );
  });

  it('reuses an already-linked open session', async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      ...pendingRegistration(),
      stripeCheckoutSessionId: 'cs_existing',
    });
    mocks.sessionRetrieve.mockResolvedValue({
      id: 'cs_existing',
      status: 'open',
      payment_status: 'unpaid',
      url: 'https://checkout.stripe.test/existing',
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get('location')).toBe(
      'https://checkout.stripe.test/existing'
    );
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it('releases an expired reservation and redirects to the event register page', async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      ...pendingRegistration(),
      inventoryExpiresAt: new Date(Date.now() - 1_000),
    });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expect(new URL(location).pathname).toBe('/events/my-event/register');
    expect(new URL(location).searchParams.get('error')).toMatch(/expired/i);
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });
});

describe('Stripe checkout Demo Mode guard (#1457)', () => {
  it('refuses PENDING checkout when event.demoMode is true and never calls Stripe', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ demoMode: true })
    );

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';
    const error = new URL(location).searchParams.get('error') ?? '';

    expect(new URL(location).pathname).toBe('/events/my-event/register');
    expect(error).toContain('Mutations are not permitted in Demo Mode.');
    expect(error).toContain('ERR_REG_002');
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it('refuses PENDING checkout on a demoMode event even if a Stripe session is already linked', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({
        demoMode: true,
        stripeCheckoutSessionId: 'cs_existing',
      })
    );
    mocks.sessionRetrieve.mockResolvedValue({
      id: 'cs_existing',
      status: 'open',
      payment_status: 'unpaid',
      url: 'https://checkout.stripe.test/existing',
    });

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expect(new URL(location).pathname).toBe('/events/my-event/register');
    expect(new URL(location).searchParams.get('error')).toContain(
      'Mutations are not permitted in Demo Mode.'
    );
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
  });

  it('still redirects CONFIRMED registrations on a demoMode event to confirmation', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ status: 'CONFIRMED', demoMode: true })
    );

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expect(new URL(location).pathname).toBe(
      '/events/my-event/confirmation'
    );
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it('creates a checkout session when event.demoMode is null (off)', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ demoMode: null })
    );
    await expectCheckoutSessionCreated();
  });

  it('creates a checkout session when event.demoMode is false (off)', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ demoMode: false })
    );
    await expectCheckoutSessionCreated();
  });
});

// #1329 (Batch D, §3/§8): the charged `unit_amount` for a discounted order must
// equal `applyDiscountCents(price, discount)` — the single money-path rounding
// authority shared by quote, charge, and receipt. Each case asserts BOTH the
// helper output AND a pinned integer literal, so a regression cannot silently
// move charge and helper together.
describe('Stripe checkout unit_amount is applyDiscountCents (#1329)', () => {
  it('charges the floored percentage-discounted amount (exact integer, 25% off $299.00)', async () => {
    const price = DEFAULT_TICKET_PRICE_CENTS; // 29900
    const discountCode = { discountPercent: 25, discountAmount: null };
    const expected = applyDiscountCents(price, discountCode);
    // Pin the literal so both the helper and the route are held to 22425.
    expect(expected).toBe(22425);

    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ price, discountCode })
    );
    await expectCheckoutSessionCreated(expected);
  });

  it('charges the FLOORED amount at a fractional-cent boundary (10% off $99.99)', async () => {
    // 9999 - (9999 * 10 / 100) = 9999 - 999.9 = 8999.1 -> floor => 8999.
    const price = 9999;
    const discountCode = { discountPercent: 10, discountAmount: null };
    const expected = applyDiscountCents(price, discountCode);
    expect(expected).toBe(8999);

    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ price, discountCode })
    );
    await expectCheckoutSessionCreated(expected);
  });

  it('charges the fixed-amount-discounted price ($15.00 off $299.00)', async () => {
    const price = DEFAULT_TICKET_PRICE_CENTS; // 29900
    const discountCode = { discountPercent: null, discountAmount: 1500 };
    const expected = applyDiscountCents(price, discountCode);
    expect(expected).toBe(28400);

    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ price, discountCode })
    );
    await expectCheckoutSessionCreated(expected);
  });
});

describe('Stripe checkout idempotency recovery (#1703)', () => {
  it('redirects to the twin-won session and does not retry create', async () => {
    mocks.registrationFindUnique
      .mockResolvedValueOnce(pendingRegistration())
      .mockResolvedValueOnce(
        pendingRegistration({ stripeCheckoutSessionId: 'cs_twin' })
      );
    mocks.sessionCreate.mockRejectedValueOnce(stripeIdempotencyError());
    mocks.sessionRetrieve.mockResolvedValue({
      id: 'cs_twin',
      status: 'open',
      payment_status: 'unpaid',
      url: 'https://checkout.stripe.test/twin',
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get('location')).toBe(
      'https://checkout.stripe.test/twin'
    );
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRetrieve).toHaveBeenCalledWith('cs_twin');
  });

  it('retries create once with a fresh key when nothing is linked', async () => {
    mocks.registrationFindUnique.mockResolvedValue(pendingRegistration());
    mocks.sessionCreate
      .mockRejectedValueOnce(stripeIdempotencyError())
      .mockResolvedValueOnce({
        id: 'cs_retry',
        url: 'https://checkout.stripe.test/retry',
      });
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await GET(checkoutRequest());

    expect(response.headers.get('location')).toBe(
      'https://checkout.stripe.test/retry'
    );
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(2);
    expect(mocks.sessionCreate.mock.calls[0][1]).toEqual({
      idempotencyKey: 'conference-os-registration-registration-1',
    });
    const retryKey = mocks.sessionCreate.mock.calls[1][1].idempotencyKey;
    expect(retryKey).toMatch(
      /^conference-os-registration-registration-1-r\d+$/
    );
    expect(retryKey).not.toBe(
      'conference-os-registration-registration-1'
    );
    expect(mocks.sessionCreate.mock.calls[1][0]).toEqual(
      mocks.sessionCreate.mock.calls[0][0]
    );
  });

  it('returns the checkout error when the retry also fails', async () => {
    mocks.registrationFindUnique.mockResolvedValue(pendingRegistration());
    mocks.sessionCreate
      .mockRejectedValueOnce(stripeIdempotencyError())
      .mockRejectedValueOnce(new Error('retry failed'));

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expect(new URL(location).pathname).toBe('/events/my-event/register');
    expect(new URL(location).searchParams.get('error')).toMatch(
      /Could not start checkout/i
    );
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(2);
  });
});
