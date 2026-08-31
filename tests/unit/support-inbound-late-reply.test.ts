/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  messageFindUnique: vi.fn(),
  messageFindFirst: vi.fn(),
  messageCreate: vi.fn(),
  caseFindUnique: vi.fn(),
  caseUpdate: vi.fn(),
  unroutedFindUnique: vi.fn(),
  queueFindMany: vi.fn(),
  eventFindUnique: vi.fn(),
  inngestSend: vi.fn(),
  receivingGet: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    supportCaseMessage: {
      findUnique: mocks.messageFindUnique,
      findFirst: mocks.messageFindFirst,
      create: mocks.messageCreate,
    },
    supportCase: {
      findUnique: mocks.caseFindUnique,
      update: mocks.caseUpdate,
    },
    unroutedInboundEmail: { findUnique: mocks.unroutedFindUnique },
    supportQueue: { findMany: mocks.queueFindMany },
    event: { findUnique: mocks.eventFindUnique },
  },
}));
vi.mock('@/inngest/client', () => ({
  inngest: { send: mocks.inngestSend },
}));
vi.mock('resend', () => ({
  Resend: class {
    emails = {
      receiving: {
        get: mocks.receivingGet,
      },
    };
  },
}));
vi.mock('@/lib/support/attachments', () => ({
  listResendAttachmentDownloads: vi.fn().mockResolvedValue([]),
  storeInboundAttachments: vi.fn().mockResolvedValue([]),
}));

import { processInboundEmail } from '@/lib/support/inbound';

describe('processInboundEmail late reply after transfer (#1745)', () => {
  const originalKey = process.env.RESEND_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESEND_API_KEY = 'test-key';
    mocks.messageFindUnique.mockResolvedValue(null);
    mocks.unroutedFindUnique.mockResolvedValue(null);
    mocks.messageFindFirst.mockResolvedValue({
      case: {
        id: 'case-transferred',
        eventId: 'evt-destination',
        status: 'OPEN',
        number: 7,
      },
    });
    mocks.messageCreate.mockResolvedValue({ id: 'msg-reply' });
    mocks.caseUpdate.mockResolvedValue({ queueId: 'q-dest' });
    mocks.queueFindMany.mockResolvedValue([]);
    mocks.eventFindUnique.mockResolvedValue({ supportEmail: null });
    mocks.inngestSend.mockResolvedValue({ ids: ['evt'] });
    mocks.receivingGet.mockResolvedValue({
      data: {
        from: 'rep@sponsor.com',
        to: ['sponsors@support.allthingsai.org'],
        received_for: ['sponsors@support.allthingsai.org'],
        subject: 'Re: [CASE-12] Booth layout',
        text: 'Following up',
        html: null,
        message_id: 'reply@mail',
        headers: {
          'in-reply-to': '<orig@mail>',
          references: '<orig@mail>',
        },
      },
      error: null,
    });
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
  });

  it('appends to the transferred case via In-Reply-To, ignoring the stale [CASE-n]', async () => {
    const result = await processInboundEmail({
      type: 'email.received',
      data: {
        email_id: 're_reply',
        from: 'rep@sponsor.com',
        to: ['sponsors@support.allthingsai.org'],
        cc: ['sponsors+other-event@attacker.example'],
        received_for: ['sponsors@support.allthingsai.org'],
        message_id: 'reply@mail',
        subject: 'Re: [CASE-12] Booth layout',
      },
    });

    expect(result).toMatchObject({
      ok: true,
      outcome: 'appended',
      caseId: 'case-transferred',
      caseNumber: 7,
    });
    expect(mocks.messageFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { messageId: { in: ['orig@mail'] } },
      }),
    );
    // Stale [CASE-12] must not be resolved against any event after transfer.
    expect(mocks.caseFindUnique).not.toHaveBeenCalled();
    expect(mocks.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          caseId: 'case-transferred',
          messageId: 'reply@mail',
        }),
      }),
    );
  });
});
