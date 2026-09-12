/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  validateApiKey: vi.fn(),
  eventFindUnique: vi.fn(),
  ticketTypeFindUnique: vi.fn(),
  registrationCreate: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationCount: vi.fn(),
  registrationFindFirst: vi.fn(),
  createRegistrationWithInventory: vi.fn(),
  notifySlackRegistrationConfirmed: vi.fn(),
}));

vi.mock('@/lib/api-auth', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const original = await importOriginal<typeof import('@/lib/api-auth')>();
  return { ...original, validateApiKey: mocks.validateApiKey };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    $queryRaw: vi.fn(async () => [{ id: 'email-match' }]),
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findUnique: mocks.ticketTypeFindUnique },
    registration: {
      create: mocks.registrationCreate,
      findMany: mocks.registrationFindMany,
      count: mocks.registrationCount,
      findFirst: mocks.registrationFindFirst,
    },
  },
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlackRegistrationConfirmed,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

vi.mock(
  '@/app/(public)/events/[eventSlug]/register/inventory',
  async (importOriginal) => {
    const original = await importOriginal<
      // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
      typeof import('@/app/(public)/events/[eventSlug]/register/inventory')
    >();
    return {
      ...original,
      createRegistrationWithInventory: mocks.createRegistrationWithInventory,
    };
  }
);

import {
  GET,
  POST,
} from '@/app/api/v1/events/[slug]/registrations/route';
import { TicketInventoryError } from '@/app/(public)/events/[eventSlug]/register/inventory';

const createdRegistration = {
  id: 'registration-1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  organization: null,
  jobTitle: null,
  qrCode: 'qr-1',
  inventoryExpiresAt: null,
  isScholarship: false,
  status: 'CONFIRMED' as const,
  createdAt: new Date('2026-07-19T12:00:00.000Z'),
};

function request(body: Record<string, unknown> = {}) {
  return new NextRequest(
    'http://localhost/api/v1/events/event-two/registrations',
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer event-one-key',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        ticketTypeId: 'ticket-2',
        ...body,
      }),
    }
  );
}

describe('registrations API event authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-2' });
    mocks.ticketTypeFindUnique.mockResolvedValue({
      id: 'ticket-2',
      eventId: 'event-2',
      name: 'General admission',
    });
    mocks.createRegistrationWithInventory.mockResolvedValue(
      createdRegistration
    );
    mocks.registrationCreate.mockResolvedValue(createdRegistration);
  });

  it('blocks an event-scoped write key before creating or notifying another event', async () => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-1',
      scopes: ['registrations:write'],
    });

    const response = await POST(request(), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error).toBe('API key is not authorized for this event');
    expect(mocks.ticketTypeFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
  });

  it('blocks an event-scoped read key from listing another event', async () => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-1',
      scopes: ['registrations:read'],
    });
    const getRequest = new NextRequest(
      'http://localhost/api/v1/events/event-two/registrations',
      { headers: { authorization: 'Bearer event-one-key' } }
    );

    const response = await GET(getRequest, {
      params: Promise.resolve({ slug: 'event-two' }),
    });

    expect(response.status).toBe(403);
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('returns the pending inventory expiration in registration listings', async () => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-2',
      scopes: ['registrations:read'],
    });
    mocks.registrationFindMany.mockResolvedValue([]);
    mocks.registrationCount.mockResolvedValue(0);
    const getRequest = new NextRequest(
      'http://localhost/api/v1/events/event-two/registrations',
      { headers: { authorization: 'Bearer event-two-key' } }
    );

    const response = await GET(getRequest, {
      params: Promise.resolve({ slug: 'event-two' }),
    });

    expect(response.status).toBe(200);
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ inventoryExpiresAt: true }),
      })
    );
  });
});

describe('registrations API inventory enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-2',
      scopes: ['registrations:write'],
    });
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-2' });
    mocks.ticketTypeFindUnique.mockResolvedValue({
      id: 'ticket-2',
      eventId: 'event-2',
      name: 'General admission',
    });
    mocks.createRegistrationWithInventory.mockResolvedValue(
      createdRegistration
    );
    mocks.registrationCreate.mockResolvedValue(createdRegistration);
  });

  it('routes the default CONFIRMED status through serializable inventory enforcement', async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.meta).toEqual({ created: true });
    expect(body.data.ticketType).toEqual({
      id: 'ticket-2',
      name: 'General admission',
    });
    expect(mocks.createRegistrationWithInventory).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: 'event-2',
        ticketTypeId: 'ticket-2',
        status: 'CONFIRMED',
      }),
      requireTicketSalesOpen: false,
    });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).toHaveBeenCalledWith({
      eventId: 'event-2',
      sourceKey: 'registration:registration-1',
    });
  });

  it('creates PENDING registrations as capacity-bound temporary holds', async () => {
    const inventoryExpiresAt = new Date('2026-07-19T12:45:00.000Z');
    mocks.createRegistrationWithInventory.mockResolvedValue({
      ...createdRegistration,
      status: 'PENDING',
      inventoryExpiresAt,
    });

    const response = await POST(request({ status: 'PENDING' }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.inventoryExpiresAt).toBe(inventoryExpiresAt.toISOString());
    expect(mocks.createRegistrationWithInventory).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'PENDING' }),
      requireTicketSalesOpen: false,
    });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
  });

  it('preserves CANCELLED as a non-inventory import', async () => {
    mocks.registrationCreate.mockResolvedValue({
      ...createdRegistration,
      status: 'CANCELLED',
    });

    const response = await POST(request({ status: 'CANCELLED' }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });

    expect(response.status).toBe(200);
    expect(mocks.registrationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'CANCELLED' }),
    });
    expect(mocks.createRegistrationWithInventory).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    ['TICKET_SOLD_OUT', '"General admission" is sold out'],
    ['EVENT_SOLD_OUT', 'This event has reached its total capacity'],
  ] as const)(
    'returns a machine-readable 409 for %s',
    async (code, message) => {
      mocks.createRegistrationWithInventory.mockRejectedValue(
        new TicketInventoryError(code, message)
      );

      const response = await POST(request(), {
        params: Promise.resolve({ slug: 'event-two' }),
      });
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body).toMatchObject({
        success: false,
        meta: { code },
        error: message,
      });
      expect(mocks.registrationCreate).not.toHaveBeenCalled();
      expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
    }
  );

  it.each([
    { eventId: 'event-2', label: 'event-scoped' },
    { eventId: null, label: 'global' },
  ])('does not grant $label API keys a capacity override', async ({ eventId }) => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId,
      scopes: ['registrations:write'],
    });

    const response = await POST(request({ capacityOverride: true }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.meta).toEqual({ code: 'CAPACITY_OVERRIDE_UNSUPPORTED' });
    expect(mocks.ticketTypeFindUnique).not.toHaveBeenCalled();
    expect(mocks.createRegistrationWithInventory).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
  });

  it('rejects an invalid status before any inventory lookup or write', async () => {
    const response = await POST(request({ status: 'PAID' }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.meta).toEqual({ code: 'INVALID_STATUS' });
    expect(mocks.ticketTypeFindUnique).not.toHaveBeenCalled();
    expect(mocks.createRegistrationWithInventory).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
  });

  it('rejects an explicit null status instead of creating confirmed inventory', async () => {
    const response = await POST(request({ status: null }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.meta).toEqual({ code: 'INVALID_STATUS' });
    expect(mocks.ticketTypeFindUnique).not.toHaveBeenCalled();
    expect(mocks.createRegistrationWithInventory).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
  });

  it.each(['GROUP_RESERVED', 'CHECKED_IN'])(
    'requires the dedicated workflow for %s',
    async (status) => {
      const response = await POST(request({ status }), {
        params: Promise.resolve({ slug: 'event-two' }),
      });
      const body = await response.json();

      expect(response.status).toBe(400);
      expect(body.meta).toEqual({ code: 'STATUS_REQUIRES_WORKFLOW' });
      expect(mocks.ticketTypeFindUnique).not.toHaveBeenCalled();
      expect(mocks.createRegistrationWithInventory).not.toHaveBeenCalled();
      expect(mocks.registrationCreate).not.toHaveBeenCalled();
      expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
    }
  );

  it('asks clients to retry after exhausted serialization conflicts', async () => {
    mocks.createRegistrationWithInventory.mockRejectedValue({ code: 'P2034' });

    const response = await POST(request(), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(body.meta).toEqual({ code: 'INVENTORY_BUSY' });
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
  });
});

describe('registrations API duplicate guard (#2001)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-2',
      scopes: ['registrations:write'],
    });
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-2' });
    mocks.ticketTypeFindUnique.mockResolvedValue({
      id: 'ticket-2',
      eventId: 'event-2',
      name: 'General admission',
    });
    mocks.registrationFindFirst.mockResolvedValue(null);
    mocks.createRegistrationWithInventory.mockResolvedValue(createdRegistration);
    mocks.registrationCreate.mockResolvedValue(createdRegistration);
  });

  it('returns 409 ALREADY_REGISTERED for an active registration under a different-case email', async () => {
    mocks.registrationFindFirst.mockResolvedValue({
      id: 'registration-0',
      clerkUserId: null,
      status: 'CONFIRMED',
    });

    const response = await POST(request({ email: ' ADA@Example.com ' }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body).toMatchObject({ success: false, meta: { code: 'ALREADY_REGISTERED' } });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: 'event-2',
          id: { in: ['email-match'] },
        }),
      })
    );
    expect(mocks.createRegistrationWithInventory).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).not.toHaveBeenCalled();
    expect(mocks.notifySlackRegistrationConfirmed).not.toHaveBeenCalled();
  });

  it('stores the normalized email and a null owner id, never the email', async () => {
    const response = await POST(request({ email: ' ADA@Example.com ' }), {
      params: Promise.resolve({ slug: 'event-two' }),
    });

    expect(response.status).toBe(200);
    expect(mocks.createRegistrationWithInventory).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: 'ada@example.com', clerkUserId: null }),
      requireTicketSalesOpen: false,
    });
  });

  it('keeps an explicit clerkUserId, and CANCELLED history imports skip the check', async () => {
    const response = await POST(
      request({ status: 'CANCELLED', clerkUserId: 'user_123' }),
      { params: Promise.resolve({ slug: 'event-two' }) }
    );

    expect(response.status).toBe(200);
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.registrationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ clerkUserId: 'user_123', status: 'CANCELLED' }),
    });
  });
});
