/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  validateApiKey: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));
vi.mock('@/lib/api-auth', () => ({
  validateApiKey: mocks.validateApiKey,
  apiResponse: (data: unknown) => Response.json({ success: true, data }),
  apiError: (message: string, status = 400) =>
    Response.json({ success: false, error: message }, { status }),
}));

import { GET } from '../../src/app/api/v1/events/[slug]/route';

function requestEvent() {
  return GET(new NextRequest('http://localhost/api/v1/events/test-event'), {
    params: Promise.resolve({ slug: 'test-event' }),
  });
}

describe('event API schedule gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validateApiKey.mockResolvedValue({ eventId: 'event-1' });
  });

  it('omits all sessions while the event schedule is draft', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'test-event',
      scheduleStatus: 'DRAFT',
      sessions: [{ id: 'session-1', title: 'Secret session' }],
    });

    const response = await requestEvent();
    const body = await response.json();

    expect(body.data.sessions).toEqual([]);
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          sessions: expect.objectContaining({ where: { isPublished: true } }),
        }),
      })
    );
  });

  it.each([null, 'PUBLISHED'] as const)('returns published sessions for %s state', async (status) => {
    const sessions = [{ id: 'session-1', title: 'Public session' }];
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'test-event',
      scheduleStatus: status,
      sessions,
    });

    const response = await requestEvent();
    const body = await response.json();
    expect(body.data.sessions).toEqual(sessions);
  });
});
