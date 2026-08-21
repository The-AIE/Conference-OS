/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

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

function pendingRegistration(
  overrides: {
    status?: string;
    demoMode?: boolean | null;
    stripeCheckoutSessionId?: string | null;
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
      price: 29900,
    },
    discountCode: null,
  };
}

async function expectCheckoutSessionCreated() {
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
    expect(mocks.registrationUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { stripeCheckoutSessionId: 'cs_test_1' },
      })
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
