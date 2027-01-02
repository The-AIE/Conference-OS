/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
import {
  CONFIRMATION_TOKEN_TTL_MS,
  issueConfirmationToken,
  verifyConfirmationToken,
} from '@/lib/confirmation-token';

const originalStripeKey = process.env.STRIPE_SECRET_KEY;
const originalConfirmationSecret = process.env.CONFIRMATION_TOKEN_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.STRIPE_SECRET_KEY = 'sk_test_inventory';
  process.env.CONFIRMATION_TOKEN_SECRET = 'test-confirmation-secret-1904';
});

afterEach(() => {
  vi.useRealTimers();
  process.env.STRIPE_SECRET_KEY = originalStripeKey;
  process.env.CONFIRMATION_TOKEN_SECRET = originalConfirmationSecret;
});

function checkoutRequest(query: { token?: string } = {}) {
  const url = new URL('http://localhost:3000/api/checkout');
  url.searchParams.set('registrationId', 'registration-1');
  url.searchParams.set('eventSlug', 'my-event');
  if (query.token) url.searchParams.set('token', query.token);
  return new NextRequest(url);
}

function expectFailClosedToRegister(location: string) {
  const url = new URL(location);
  expect(url.pathname).toBe('/events/my-event/register');
  expect(location).not.toContain('/confirmation');
  expect(url.searchParams.get('error') ?? '').toContain('ERR_REG_005');
}

function matchingToken(registrationId = 'registration-1', eventSlug = 'my-event') {
  const token = issueConfirmationToken(registrationId, eventSlug);
  expect(token).toBeTruthy();
  return token!;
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
    eventSlug?: string;
    ticketOrderId?: string | null;
    transferCount?: number;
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
    createdAt: new Date(),
    inventoryExpiresAt: new Date(Date.now() + 45 * 60 * 1000),
    stripeCheckoutSessionId:
      overrides.stripeCheckoutSessionId === undefined
        ? null
        : overrides.stripeCheckoutSessionId,
    event: { slug: overrides.eventSlug ?? 'my-event', demoMode: overrides.demoMode },
    ticketOrderId: overrides.ticketOrderId ?? null,
    transferCount: overrides.transferCount ?? 0,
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

function expectReadOnlyCheckout() {
  expect(mocks.registrationFindUnique).toHaveBeenCalledTimes(1);
  expect(mocks.registrationFindUnique).toHaveBeenCalledWith({
    where: { id: 'registration-1', event: { slug: 'my-event' } },
    include: { event: true, ticketType: true, discountCode: true, ticketOrder: { select: { stripeInvoiceId: true, paymentMethod: true, invoice: { select: { status: true } } } } },
  });
  expectNoCheckoutSideEffects();
}

function expectNoCheckoutSideEffects() {
  expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  expect(mocks.sessionCreate).not.toHaveBeenCalled();
  expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
  expect(mocks.sessionExpire).not.toHaveBeenCalled();
}

async function responseContract(response: Response) {
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.text(),
  };
}

function registerFailure(message: string) {
  return {
    status: 307,
    headers: { location: `http://localhost:3000/events/my-event/register?error=${encodeURIComponent(message)}` },
    body: '',
  };
}


async function expectConfirmationResponse(response: Response, transferCount: number) {
  const location = response.headers.get('location')!;
  const url = new URL(location);
  expect(url.pathname).toBe('/events/my-event/confirmation');
  const token = url.searchParams.get('token');
  expect(token).toBeTruthy();
  const payload = verifyConfirmationToken(token!, 'my-event');
  expect(payload?.rid).toBe('registration-1');
  expect(payload?.tc ?? 0).toBe(transferCount);
  expect(await responseContract(response)).toEqual({
    status: 307,
    headers: { location: `http://localhost:3000/events/my-event/confirmation?token=${encodeURIComponent(token!)}` },
    body: '',
  });
}

describe('Stripe checkout event scope before invoice responses (#658)', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns identical complete not-found responses for unknown and cross-event IDs regardless of an invoice', async () => {
    const responses = [];
    const queries = [];
    for (const registration of [
      null,
      pendingRegistration({ eventSlug: 'other-event' }),
      pendingRegistration({ eventSlug: 'other-event', ticketOrderId: 'order-fixture' }),
    ]) {
      vi.clearAllMocks();
      // Model the database predicate so an unscoped lookup would return the foreign row.
      mocks.registrationFindUnique.mockImplementation(async ({ where }) =>
        registration !== null && registration.id === where.id &&
        (!where.event || registration.event.slug === where.event.slug)
          ? registration : null
      );

      const response = await responseContract(await GET(checkoutRequest()));

      responses.push(response);
      expect(mocks.registrationFindUnique).toHaveBeenCalledTimes(1);
      queries.push(mocks.registrationFindUnique.mock.calls[0][0]);
      expectNoCheckoutSideEffects();
    }
    expect(responses[1]).toEqual(responses[0]);
    expect(responses[2]).toEqual(responses[0]);
    expect(responses[0]).toEqual(registerFailure(
      'Registration not found. Please register again. (ERR_REG_001)'
    ));
    for (const query of queries) {
      expect(query).toEqual({
        where: { id: 'registration-1', event: { slug: 'my-event' } },
        include: { event: true, ticketType: true, discountCode: true, ticketOrder: { select: { stripeInvoiceId: true, paymentMethod: true, invoice: { select: { status: true } } } } },
      });
    }
  });

  it('fails closed with the existing missing registration response', async () => {
    mocks.registrationFindUnique.mockResolvedValue(null);

    expect(await responseContract(await GET(checkoutRequest()))).toEqual(registerFailure(
      'Registration not found. Please register again. (ERR_REG_001)'
    ));
    expectReadOnlyCheckout();
  });

  it.each([
    { status: 'PENDING', demoMode: false, message: 'Use the invoice to pay for this registration. (ERR_REG_002)' },
    { status: 'CANCELLED', demoMode: false, message: 'This registration can no longer be paid. Please register again. (ERR_REG_002)' },
    { status: 'REFUNDED', demoMode: false, message: 'This registration can no longer be paid. Please register again. (ERR_REG_002)' },
    { status: 'FUTURE_STATUS', demoMode: false, message: 'This registration can no longer be paid. Please register again. (ERR_REG_002)' },
    { status: 'PENDING', demoMode: true, message: 'Mutations are not permitted in Demo Mode. (ERR_REG_002)' },
  ])('preserves invoice state and guard precedence ($status, demo=$demoMode)', async ({ status, demoMode, message }) => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ status, demoMode, ticketOrderId: 'order-fixture' })
    );

    expect(await responseContract(await GET(checkoutRequest()))).toEqual(registerFailure(message));
    expectReadOnlyCheckout();
  });

});

describe('Stripe checkout sale-window handoff (#523)', () => {
  const reservedAt = new Date('2026-11-30T12:59:00.000Z');
  const saleEndsAt = new Date('2026-11-30T13:00:00.000Z');
  const inventoryExpiresAt = new Date('2026-11-30T13:45:00.000Z');

  function heldRegistration() {
    const registration = pendingRegistration();
    return {
      ...registration,
      createdAt: reservedAt,
      inventoryExpiresAt,
      ticketType: {
        ...registration.ticketType,
        saleStartsAt: new Date('2026-11-30T12:00:00.000Z'),
        saleEndsAt,
      },
    };
  }

  it('creates checkout after sales end for a hold reserved inside the window, with the original expiry and price', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T13:01:00.000Z'));
    mocks.registrationFindUnique.mockResolvedValue(heldRegistration());

    await expectCheckoutSessionCreated();

    expect(mocks.sessionCreate.mock.calls[0][0].expires_at).toBe(
      new Date('2026-11-30T13:35:00.000Z').getTime() / 1000
    );
    expect(mocks.registrationUpdateMany.mock.calls[0][0].data).toEqual({
      stripeCheckoutSessionId: 'cs_test_1',
    });
  });

  it('reuses an open session after sales end without extending the reservation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T13:20:00.000Z'));
    mocks.registrationFindUnique.mockResolvedValue({
      ...heldRegistration(), stripeCheckoutSessionId: 'cs_existing',
    });
    mocks.sessionRetrieve.mockResolvedValue({
      id: 'cs_existing', status: 'open', url: 'https://checkout.stripe.test/existing',
    });

    const response = await GET(checkoutRequest());

    expect(response.headers.get('location')).toBe('https://checkout.stripe.test/existing');
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdateMany).not.toHaveBeenCalled();
  });

  it('still cancels an expired hold created inside the sale window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(inventoryExpiresAt);
    mocks.registrationFindUnique.mockResolvedValue(heldRegistration());
    mocks.registrationUpdateMany.mockResolvedValue({ count: 1 });

    const response = await GET(checkoutRequest());

    expect(new URL(response.headers.get('location')!).pathname).toBe('/events/my-event/register');
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith({
      where: { id: 'registration-1', status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionRetrieve).not.toHaveBeenCalled();
  });
});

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
    expect(mocks.sessionCreate.mock.calls[0][0]).not.toHaveProperty('payment_method_types');
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        allowed_payment_method_types: ['card'],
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

  it('refuses to mint a confirmation URL for a demoMode CONFIRMED registration without a capability token', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ status: 'CONFIRMED', demoMode: true })
    );

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expectFailClosedToRegister(location);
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

  it('charges a community partner code exactly as the partner e2e saves it (25% off $100.00, #27)', async () => {
    // Same ticket price and code as tests/e2e/partner-discount-link.spec.ts,
    // which proves the saved registration carries this discount code.
    const price = 10000;
    const discountCode = { discountPercent: 25, discountAmount: null };
    const expected = applyDiscountCents(price, discountCode);
    expect(expected).toBe(7500);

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

describe('Stripe checkout confirmation capability (#1904)', () => {
  it('refuses to mint a confirmation URL on paid-session return without a capability token', async () => {
    mocks.registrationFindUnique.mockResolvedValue(
      pendingRegistration({ stripeCheckoutSessionId: 'cs_paid' })
    );
    mocks.sessionRetrieve.mockResolvedValue({
      id: 'cs_paid',
      status: 'complete',
      payment_status: 'paid',
    });

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expectFailClosedToRegister(location);
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionRetrieve).toHaveBeenCalledWith('cs_paid');
  });

  it('refuses to mint a confirmation URL on idempotency-recovery paid-session return without a capability token', async () => {
    mocks.registrationFindUnique
      .mockResolvedValueOnce(pendingRegistration())
      .mockResolvedValueOnce(
        pendingRegistration({ stripeCheckoutSessionId: 'cs_twin' })
      );
    mocks.sessionCreate.mockRejectedValueOnce(stripeIdempotencyError());
    mocks.sessionRetrieve.mockResolvedValue({
      id: 'cs_twin',
      status: 'complete',
      payment_status: 'paid',
    });

    const response = await GET(checkoutRequest());
    const location = response.headers.get('location') ?? '';

    expectFailClosedToRegister(location);
    expect(mocks.sessionCreate).toHaveBeenCalledTimes(1);
    expect(mocks.sessionRetrieve).toHaveBeenCalledWith('cs_twin');
  });

  describe.each([null, 'order-fixture'])('confirmed registration (invoice=%s)', (ticketOrderId) => {
    describe.each([false, true])('demo=%s', (demoMode) => {
      beforeEach(() => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
        mocks.registrationFindUnique.mockResolvedValue(
          pendingRegistration({ status: 'CONFIRMED', demoMode, ticketOrderId, transferCount: 1 })
        );
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it.each(['missing', 'malformed', 'wrong-event', 'wrong-registration', 'expired'])(
        'refuses to mint a confirmation URL for a %s capability', async (kind) => {
          const token = kind === 'missing' ? undefined
            : kind === 'malformed' ? 'invalid-capability'
            : issueConfirmationToken(
              kind === 'wrong-registration' ? 'registration-2' : 'registration-1',
              kind === 'wrong-event' ? 'other-event' : 'my-event',
              kind === 'expired' ? Date.now() - CONFIRMATION_TOKEN_TTL_MS - 60_000 : undefined,
              undefined, undefined, 1
            )!;
          if (kind !== 'missing') expect(token).toBeTruthy();

          const response = await GET(checkoutRequest({ token }));

          expectFailClosedToRegister(response.headers.get('location')!);
          expect(await responseContract(response)).toEqual(registerFailure(
            'This confirmation link is invalid or has expired. (ERR_REG_005)'
          ));
          expectReadOnlyCheckout();
        }
      );

      it('redirects a CONFIRMED registration to confirmation when the capability token matches', async () => {
        mocks.registrationFindUnique.mockResolvedValue(
          pendingRegistration({ status: 'CONFIRMED', demoMode, ticketOrderId })
        );
        const response = await GET(checkoutRequest({ token: matchingToken() }));

        await expectConfirmationResponse(response, 0);
        expectReadOnlyCheckout();
      });
    });
  });
});

describe('transferred confirmation capabilities (#526)', () => {
  describe.each([null, 'order-fixture'])('invoice=%s', (ticketOrderId) => {
    describe.each([false, true])('demo=%s', (demoMode) => {
      beforeEach(() => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
        mocks.registrationFindUnique.mockResolvedValue(
          pendingRegistration({ status: 'CONFIRMED', demoMode, ticketOrderId, transferCount: 1 })
        );
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it('rejects stale checkout capabilities for a confirmed ticket', async () => {
        const response = await GET(checkoutRequest({ token: matchingToken() }));

        expectFailClosedToRegister(response.headers.get('location')!);
        expect(await responseContract(response)).toEqual(registerFailure(
          'This confirmation link is invalid or has expired. (ERR_REG_005)'
        ));
        expectReadOnlyCheckout();
      });

      it('preserves the generation in the current holder checkout redirect', async () => {
        const token = issueConfirmationToken('registration-1', 'my-event', undefined, undefined, undefined, 1)!;
        const response = await GET(checkoutRequest({ token }));

        await expectConfirmationResponse(response, 1);
        expectReadOnlyCheckout();
      });
    });
  });
});
