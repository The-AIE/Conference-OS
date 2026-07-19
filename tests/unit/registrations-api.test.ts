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
  notifySlackRegistrationConfirmed: vi.fn(),
}));

vi.mock('@/lib/api-auth', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api-auth')>();
  return { ...original, validateApiKey: mocks.validateApiKey };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    ticketType: { findUnique: mocks.ticketTypeFindUnique },
    registration: {
      create: mocks.registrationCreate,
      findMany: mocks.registrationFindMany,
      count: mocks.registrationCount,
    },
  },
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackRegistrationConfirmed: mocks.notifySlackRegistrationConfirmed,
}));

import {
  GET,
  POST,
} from '@/app/api/v1/events/[slug]/registrations/route';

function request() {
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
      }),
    }
  );
}

describe('registrations API event authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-2' });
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
});
