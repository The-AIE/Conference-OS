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
  scholarshipCreate: vi.fn(),
}));

vi.mock('@/lib/api-auth', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const original = await importOriginal<typeof import('@/lib/api-auth')>();
  return { ...original, validateApiKey: mocks.validateApiKey };
});
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    scholarshipApplication: { create: mocks.scholarshipCreate },
  },
}));

import { POST } from '@/app/api/v1/events/[slug]/scholarships/route';

function request(linkedinUrl: unknown) {
  return new NextRequest('http://localhost/api/v1/events/cosmic/scholarships', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      category: 'STUDENT',
      careerSituation: 'Student seeking a career in computing.',
      whyAttending: 'To learn from the conference community.',
      linkedinUrl,
    }),
  });
}

describe('scholarships API URL boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateApiKey.mockResolvedValue({
      keyId: 'key-1',
      eventId: 'event-1',
      scopes: ['scholarships:write'],
    });
    mocks.eventFindUnique.mockResolvedValue({ id: 'event-1' });
    mocks.scholarshipCreate.mockResolvedValue({
      id: 'application-1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      category: 'STUDENT',
      status: 'PENDING',
      createdAt: new Date('2027-01-01T00:00:00.000Z'),
    });
  });

  it('stores a normalized LinkedIn URL', async () => {
    const response = await POST(request(' https://linkedin.example/ada '), {
      params: Promise.resolve({ slug: 'cosmic' }),
    });
    expect(response.status).toBe(200);
    expect(mocks.scholarshipCreate.mock.calls[0]?.[0].data.linkedinUrl).toBe(
      'https://linkedin.example/ada'
    );
  });

  it('returns 400 and does not write an unsafe LinkedIn URL', async () => {
    const response = await POST(request('javascript:alert(1)'), {
      params: Promise.resolve({ slug: 'cosmic' }),
    });
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.error).toMatch(/HTTP or HTTPS/);
    expect(mocks.scholarshipCreate).not.toHaveBeenCalled();
  });
});
