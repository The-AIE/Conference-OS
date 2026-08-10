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

function pendingRegistration() {
  return {
    id: 'registration-1',
    eventId: 'event-1',
    email: 'ada@example.com',
    status: 'PENDING',
    createdAt: new Date('2026-07-19T04:00:00.000Z'),
    inventoryExpiresAt: new Date(Date.now() + 45 * 60 * 1000),
    stripeCheckoutSessionId: null,
    event: { slug: 'my-event' },
    ticketType: {
      name: 'General Admission',
      description: 'Conference pass',
      price: 29900,
    },
    discountCode: null,
  };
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
