/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  messageFindFirst: vi.fn(),
  messageFindUnique: vi.fn(),
  caseFindUnique: vi.fn(),
  unroutedFindUnique: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    supportCaseMessage: {
      findFirst: mocks.messageFindFirst,
      findUnique: mocks.messageFindUnique,
    },
    supportCase: { findUnique: mocks.caseFindUnique },
    unroutedInboundEmail: { findUnique: mocks.unroutedFindUnique },
  },
}));
vi.mock('@/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('resend', () => ({ Resend: class {} }));

import { findCaseByThread } from '@/lib/support/inbound';

describe('findCaseByThread (#1745 existing-thread wins)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.messageFindFirst.mockResolvedValue(null);
    mocks.caseFindUnique.mockResolvedValue(null);
  });

  it('matches by stored message-id globally, ignoring eventId and stale [CASE-n]', async () => {
    mocks.messageFindFirst.mockResolvedValue({
      case: {
        id: 'case-1',
        eventId: 'evt-new',
        status: 'OPEN',
        number: 99,
      },
    });
    const matched = await findCaseByThread({
      eventId: null,
      messageIds: ['orig@mail'],
      caseNumber: 12,
    });
    expect(matched).toEqual({
      id: 'case-1',
      eventId: 'evt-new',
      status: 'OPEN',
      number: 99,
    });
    expect(mocks.messageFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { messageId: { in: ['orig@mail'] } },
      }),
    );
    expect(mocks.caseFindUnique).not.toHaveBeenCalled();
  });

  it('does not use [CASE-n] when eventId is unknown (post-transfer stale token)', async () => {
    const matched = await findCaseByThread({
      eventId: null,
      messageIds: [],
      caseNumber: 12,
    });
    expect(matched).toBeNull();
    expect(mocks.caseFindUnique).not.toHaveBeenCalled();
  });

  it('late reply after transfer attaches via In-Reply-To, not the old case number', async () => {
    mocks.messageFindFirst.mockResolvedValue({
      case: {
        id: 'case-transferred',
        eventId: 'evt-destination',
        status: 'OPEN',
        number: 7,
      },
    });
    const matched = await findCaseByThread({
      eventId: null,
      messageIds: ['orig@mail'],
      caseNumber: 12,
    });
    expect(matched?.id).toBe('case-transferred');
    expect(matched?.eventId).toBe('evt-destination');
    expect(matched?.number).toBe(7);
    expect(mocks.caseFindUnique).not.toHaveBeenCalled();
  });
});
