/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindFirst: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationCount: vi.fn(),
  savedSegmentFindFirst: vi.fn(),
  savedSegmentFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  broadcastCreate: vi.fn(),
  broadcastFindFirst: vi.fn(),
  broadcastUpdate: vi.fn(),
  broadcastUpdateMany: vi.fn(),
  broadcastRecipientCreateMany: vi.fn(),
  broadcastRecipientUpdateMany: vi.fn(),
  broadcastRecipientCount: vi.fn(),
  commPreferenceFindMany: vi.fn(),
  sendEmail: vi.fn(),
  notifySlackAnnouncement: vi.fn(),
  inngestSend: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: mocks.eventFindFirst },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    registration: {
      findMany: mocks.registrationFindMany,
      count: mocks.registrationCount,
    },
    savedSegment: {
      findFirst: mocks.savedSegmentFindFirst,
      findMany: mocks.savedSegmentFindMany,
    },
    eventIntegration: { findUnique: mocks.eventIntegrationFindUnique },
    broadcast: {
      create: mocks.broadcastCreate,
      findFirst: mocks.broadcastFindFirst,
      update: mocks.broadcastUpdate,
      updateMany: mocks.broadcastUpdateMany,
    },
    broadcastRecipient: {
      createMany: mocks.broadcastRecipientCreateMany,
      updateMany: mocks.broadcastRecipientUpdateMany,
      count: mocks.broadcastRecipientCount,
    },
    commPreference: {
      findMany: mocks.commPreferenceFindMany,
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({
        broadcast: {
          create: mocks.broadcastCreate,
          update: mocks.broadcastUpdate,
        },
        broadcastRecipient: {
          createMany: mocks.broadcastRecipientCreateMany,
        },
      })
    ),
  },
}));

vi.mock('@/lib/resend', async (importOriginal) => ({
  ...(await importOriginal()),
  sendEmail: mocks.sendEmail,
}));

vi.mock('@/lib/twilio', () => ({
  isTwilioConfigured: vi.fn(() => false),
  normalizePhone: vi.fn(() => null),
  sendSms: vi.fn(),
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackAnnouncement: mocks.notifySlackAnnouncement,
}));
vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/inngest/client', () => ({
  inngest: {
    send: mocks.inngestSend,
    createFunction: vi.fn(),
  },
}));

import {
  previewBroadcastAudience,
  searchMessagingAttendees,
  sendBroadcast,
  sendTestBroadcast,
} from '@/app/(admin)/organizer/events/[slug]/messaging/actions';
import { BROADCAST_EMPTY_RECIPIENTS_ERROR } from '@/lib/broadcast-delivery';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.getCurrentUser.mockResolvedValue({
    id: 'admin_1',
    email: 'admin@example.com',
  });
  mocks.eventFindFirst.mockResolvedValue({
    id: 'event_1',
    name: 'Example Conf',
    slug: 'example-conf',
  });
  mocks.ticketTypeFindMany.mockResolvedValue([]);
  mocks.registrationFindMany.mockResolvedValue([]);
  mocks.registrationCount.mockResolvedValue(0);
  mocks.savedSegmentFindFirst.mockResolvedValue(null);
  mocks.savedSegmentFindMany.mockResolvedValue([]);
  mocks.broadcastCreate.mockResolvedValue({ id: 'broadcast_1' });
  mocks.broadcastFindFirst.mockResolvedValue(null);
  mocks.broadcastUpdate.mockResolvedValue({});
  mocks.broadcastUpdateMany.mockResolvedValue({ count: 1 });
  mocks.broadcastRecipientCreateMany.mockResolvedValue({ count: 0 });
  mocks.broadcastRecipientUpdateMany.mockResolvedValue({ count: 1 });
  mocks.broadcastRecipientCount.mockResolvedValue(1);
  mocks.commPreferenceFindMany.mockResolvedValue([]);
  mocks.eventIntegrationFindUnique.mockResolvedValue(null);
  mocks.notifySlackAnnouncement.mockResolvedValue({ success: true });
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.inngestSend.mockResolvedValue({ ids: ['evt'] });
});

describe('messaging authorization (#370)', () => {
  it('does not read or send when requireEventPermission denies sendBroadcast', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Hi',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.broadcastCreate).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('does not send a test when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      sendTestBroadcast({
        eventId: 'event_1',
        slug: 'example-conf',
        subject: 'Hi',
        body: 'Hello',
        bodyFormat: 'plain',
      })
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('does not count an audience when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      previewBroadcastAudience({
        eventId: 'event_1',
        slug: 'example-conf',
        audience: { mode: 'segment' },
      })
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    // previewBroadcastAudience counts with registration.count, not findMany.
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('does not search attendees when requireEventPermission denies', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('unauthorized'));
    await expect(
      searchMessagingAttendees({
        eventId: 'event_1',
        slug: 'example-conf',
        search: 'avery',
      })
    ).rejects.toThrow('unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it('returns Invalid broadcast request for null sendBroadcast input and does not call the guard', async () => {
    const result = await sendBroadcast(null as never);
    expect(result).toEqual({ success: false, error: 'Invalid broadcast request' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
  });

  it('calls the guard before any database read for a valid sendBroadcast', async () => {
    const result = await sendBroadcast({
      requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
      eventId: 'event_1',
      slug: 'example-conf',
      channel: 'EMAIL',
      subject: 'Hi',
      body: 'Hello',
      bodyFormat: 'plain',
      audience: { mode: 'segment' },
    });
    expect(result).toEqual({ success: false, error: 'No recipients match this audience' });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindFirst.mock.invocationCallOrder[0]!,
    );
  });

  it('returns Choose a valid event for null sendTestBroadcast input and does not call the guard', async () => {
    const result = await sendTestBroadcast(null as never);
    expect(result).toEqual({ success: false, error: 'Choose a valid event' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('calls the guard before any database read for a valid sendTestBroadcast', async () => {
    const result = await sendTestBroadcast({
      eventId: 'event_1',
      slug: 'example-conf',
      subject: 'Hi',
      body: 'Hello',
      bodyFormat: 'plain',
    });
    expect(result).toEqual({ success: true });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindFirst.mock.invocationCallOrder[0]!,
    );
  });

  it('returns Choose a valid event for null previewBroadcastAudience input and does not call the guard', async () => {
    const result = await previewBroadcastAudience(null as never);
    expect(result).toEqual({ success: false, error: 'Choose a valid event' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.registrationCount).not.toHaveBeenCalled();
  });

  it('calls the guard before any database read for a valid previewBroadcastAudience', async () => {
    const result = await previewBroadcastAudience({
      eventId: 'event_1',
      slug: 'example-conf',
      audience: { mode: 'segment' },
    });
    expect(result).toEqual({ success: true, total: 0, smsEligible: 0 });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindFirst.mock.invocationCallOrder[0]!,
    );
  });

  it('returns Choose a valid event for null searchMessagingAttendees input and does not call the guard', async () => {
    const result = await searchMessagingAttendees(null as never);
    expect(result).toEqual({ success: false, error: 'Choose a valid event' });
    expect(mocks.requireEventPermission).not.toHaveBeenCalled();
    expect(mocks.eventFindFirst).not.toHaveBeenCalled();
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it('calls the guard before any database read for a valid searchMessagingAttendees', async () => {
    const result = await searchMessagingAttendees({
      eventId: 'event_1',
      slug: 'example-conf',
      search: 'avery',
    });
    expect(result.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireEventPermission.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindFirst.mock.invocationCallOrder[0]!,
    );
    expect(mocks.eventFindFirst.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.registrationFindMany.mock.invocationCallOrder[0]!,
    );
  });
});

describe('messaging test delivery', () => {
  it('authorizes first and resolves the destination from the current admin', async () => {
    const result = await sendTestBroadcast({
      eventId: 'event_1',
      slug: 'example-conf',
      subject: 'Doors open',
      body:
        '<p onclick="alert(1)">Hello <strong>team</strong></p>' +
        '<script>alert(1)</script>',
      bodyFormat: 'html',
      to: 'attacker@example.com',
    } as Parameters<typeof sendTestBroadcast>[0] & { to: string });

    expect(result).toEqual({ success: true });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventId: 'event_1',
    });
    expect(mocks.requireAdmin).toHaveBeenCalledOnce();
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'admin@example.com',
        subject: '[Test] Doors open',
        text: 'Hello team',
      })
    );
    const providerInput = mocks.sendEmail.mock.calls[0]?.[0];
    expect(providerInput.html).toContain('<p>Hello <strong>team</strong></p>');
    expect(providerInput.html).not.toMatch(/onclick|script/iu);
  });

  it('sends the test from the same From a real broadcast would use', async () => {
    const originalFromEmail = process.env.RESEND_FROM_EMAIL;
    process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';
    try {
      await sendTestBroadcast({
        eventId: 'event_1',
        slug: 'example-conf',
        subject: 'Doors open',
        body: 'Hello',
        bodyFormat: 'plain',
      });
      const defaultFrom = mocks.sendEmail.mock.calls[0]?.[0].from;
      expect(defaultFrom).toMatch(/^".+" <events@example\.org>$/u);

      mocks.sendEmail.mockClear();
      mocks.eventIntegrationFindUnique.mockResolvedValue({
        config: { fromEmail: 'hello@example.com', fromName: 'Conf Team' },
      });
      await sendTestBroadcast({
        eventId: 'event_1',
        slug: 'example-conf',
        subject: 'Doors open',
        body: 'Hello',
        bodyFormat: 'plain',
      });
      expect(mocks.sendEmail.mock.calls[0]?.[0].from).toBe(
        '"Conf Team" <hello@example.com>'
      );
    } finally {
      if (originalFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
      else process.env.RESEND_FROM_EMAIL = originalFromEmail;
    }
  });

  it('fails closed when the signed-in account has no email address', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'admin_1' });

    await expect(
      sendTestBroadcast({
        eventId: 'event_1',
        slug: 'example-conf',
        subject: 'Doors open',
        body: '<p>Hello</p>',
        bodyFormat: 'html',
      })
    ).resolves.toEqual({
      success: false,
      error: 'Your account does not have an email address',
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('validates event ownership before calling the provider', async () => {
    mocks.eventFindFirst.mockResolvedValue(null);

    await expect(
      sendTestBroadcast({
        eventId: 'event_other',
        slug: 'example-conf',
        subject: 'Doors open',
        body: '<p>Hello</p>',
        bodyFormat: 'html',
      })
    ).resolves.toEqual({ success: false, error: 'Event not found' });
    expect(mocks.eventFindFirst).toHaveBeenCalledWith({
      where: { id: 'event_other', slug: 'example-conf' },
      select: { name: true },
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});

describe('rich broadcast delivery', () => {
  it('stores sanitized HTML and sends only derived text to plain channels', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);

    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Event update',
        body:
          '<h2>Doors open</h2><p onclick="bad()">Hello <strong>Avery</strong></p>' +
          '<script>alert(1)</script>',
        bodyFormat: 'html',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        recipientCount: 1,
        emailSent: 0,
        smsSent: 0,
        failed: 0,
        queued: true,
      })
    );

    const stored = mocks.broadcastCreate.mock.calls[0]?.[0].data.body;
    expect(stored).toBe(
      '<h2>Doors open</h2><p>Hello <strong>Avery</strong></p>'
    );
    // Enqueue instead of send: the worker reconstructs and sends.
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.notifySlackAnnouncement).not.toHaveBeenCalled();
    expect(mocks.inngestSend).toHaveBeenCalledWith({
      name: 'broadcast/send.requested',
      data: { broadcastId: 'broadcast_1', eventId: 'event_1' },
      id: 'broadcast-send-broadcast_1',
    });
  });

  it('does not send from the action when enqueueing a vendor audience', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_vendor',
        firstName: 'Vee',
        lastName: 'Vendor',
        email: 'vendor@example.com',
        phone: null,
        smsConsent: false,
        ticketType: { roleKind: 'VENDOR', isVendor: true },
      },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'b2c3d4e5-6f70-4891-b123-456789abcdef',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Vendor ops',
        body: 'Hello vendor',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        emailSent: 0,
        queued: true,
      })
    );

    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.inngestSend).toHaveBeenCalledWith({
      name: 'broadcast/send.requested',
      data: { broadcastId: 'broadcast_1', eventId: 'event_1' },
      id: 'broadcast-send-broadcast_1',
    });
  });

  it('skips recipients who opted out of email event_updates (#50)', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
      {
        id: 'registration_2',
        firstName: 'Jordan',
        lastName: 'Hale',
        email: 'jordan@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.commPreferenceFindMany.mockResolvedValue([
      { email: 'avery@example.com' },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'a1b2c3d4-5e6f-4789-a012-3456789abcde',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Event update',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        emailSent: 0,
        queued: true,
      })
    );

    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.broadcastRecipientCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          email: 'jordan@example.com',
          channel: 'EMAIL',
        }),
      ],
    });
    expect(mocks.inngestSend).toHaveBeenCalledOnce();
  });

  it('fails closed when inngest.send throws after recipients persist', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.inngestSend.mockRejectedValueOnce(new Error('inngest down'));

    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Event update',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual({
      success: false,
      error: 'Could not queue this broadcast for delivery. Try again.',
      recipientCount: 1,
      emailSent: 0,
      smsSent: 0,
      failed: 0,
      reuseRequestId: true,
    });
    expect(mocks.broadcastRecipientCreateMany).toHaveBeenCalledOnce();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('P2002 on SENDING re-enqueues with the same deterministic event id', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.broadcastCreate.mockRejectedValueOnce({ code: 'P2002' });
    mocks.broadcastFindFirst.mockResolvedValueOnce({
      id: 'broadcast_1',
      status: 'SENDING',
      recipientCount: 4,
      emailSent: 1,
      smsSent: 0,
      failedCount: 0,
    });

    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Event update',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual({
      success: false,
      error: 'This broadcast is already being processed',
      recipientCount: 4,
      emailSent: 1,
      smsSent: 0,
      failed: 0,
      reuseRequestId: true,
    });
    expect(mocks.inngestSend).toHaveBeenCalledOnce();
    expect(mocks.inngestSend).toHaveBeenCalledWith({
      name: 'broadcast/send.requested',
      data: { broadcastId: 'broadcast_1', eventId: 'event_1' },
      id: 'broadcast-send-broadcast_1',
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('enqueue-failure-then-retry: P2002 re-sends the same deterministic event id', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.inngestSend.mockRejectedValueOnce(new Error('inngest down'));

    const input = {
      requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
      eventId: 'event_1',
      slug: 'example-conf',
      channel: 'EMAIL' as const,
      subject: 'Event update',
      body: 'Hello',
      bodyFormat: 'plain' as const,
      audience: { mode: 'segment' },
    };

    await expect(sendBroadcast(input)).resolves.toEqual(
      expect.objectContaining({
        success: false,
        reuseRequestId: true,
      })
    );
    expect(mocks.inngestSend).toHaveBeenCalledTimes(1);
    expect(mocks.inngestSend).toHaveBeenCalledWith({
      name: 'broadcast/send.requested',
      data: { broadcastId: 'broadcast_1', eventId: 'event_1' },
      id: 'broadcast-send-broadcast_1',
    });

    mocks.broadcastCreate.mockRejectedValueOnce({ code: 'P2002' });
    mocks.broadcastFindFirst.mockResolvedValueOnce({
      id: 'broadcast_1',
      status: 'SENDING',
      recipientCount: 1,
      emailSent: 0,
      smsSent: 0,
      failedCount: 0,
    });
    mocks.inngestSend.mockResolvedValueOnce({ ids: ['evt'] });

    await expect(sendBroadcast(input)).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: 'This broadcast is already being processed',
        reuseRequestId: true,
      })
    );
    expect(mocks.inngestSend).toHaveBeenCalledTimes(2);
    expect(mocks.inngestSend.mock.calls[1]?.[0]).toEqual({
      name: 'broadcast/send.requested',
      data: { broadcastId: 'broadcast_1', eventId: 'event_1' },
      id: 'broadcast-send-broadcast_1',
    });
    expect(mocks.inngestSend.mock.calls[0]?.[0].id).toBe(
      mocks.inngestSend.mock.calls[1]?.[0].id
    );
  });

  it('createMany failure then P2002 retry marks FAILED instead of enqueueing an empty send', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.broadcastRecipientCreateMany.mockRejectedValueOnce(
      new Error('db down during createMany')
    );

    const input = {
      requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
      eventId: 'event_1',
      slug: 'example-conf',
      channel: 'EMAIL' as const,
      subject: 'Event update',
      body: 'Hello',
      bodyFormat: 'plain' as const,
      audience: { mode: 'segment' },
    };

    await expect(sendBroadcast(input)).rejects.toThrow(
      'db down during createMany'
    );
    expect(mocks.broadcastCreate).toHaveBeenCalledOnce();
    expect(mocks.inngestSend).not.toHaveBeenCalled();

    mocks.broadcastCreate.mockRejectedValueOnce({ code: 'P2002' });
    mocks.broadcastFindFirst.mockResolvedValueOnce({
      id: 'broadcast_1',
      status: 'SENDING',
      recipientCount: 1,
      emailSent: 0,
      smsSent: 0,
      failedCount: 0,
    });
    mocks.broadcastRecipientCount.mockResolvedValueOnce(0);

    await expect(sendBroadcast(input)).resolves.toEqual({
      success: false,
      error: BROADCAST_EMPTY_RECIPIENTS_ERROR,
      recipientCount: 1,
      emailSent: 0,
      smsSent: 0,
      failed: 1,
    });
    expect(mocks.inngestSend).not.toHaveBeenCalled();
    expect(mocks.broadcastUpdateMany).toHaveBeenCalledWith({
      where: { id: 'broadcast_1', status: 'SENDING' },
      data: expect.objectContaining({
        status: 'FAILED',
        emailSent: 0,
        smsSent: 0,
        failedCount: 1,
      }),
    });
  });

  it('P2002 on SENT/PARTIAL returns success with the existing counts', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.broadcastCreate.mockRejectedValueOnce({ code: 'P2002' });
    mocks.broadcastFindFirst.mockResolvedValueOnce({
      status: 'SENT',
      recipientCount: 3,
      emailSent: 3,
      smsSent: 0,
      failedCount: 0,
    });

    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Event update',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual({
      success: true,
      error: undefined,
      recipientCount: 3,
      emailSent: 3,
      smsSent: 0,
      failed: 0,
    });
    expect(mocks.inngestSend).not.toHaveBeenCalled();
  });

  it('P2002 on PARTIAL returns success with the existing counts', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.broadcastCreate.mockRejectedValueOnce({ code: 'P2002' });
    mocks.broadcastFindFirst.mockResolvedValueOnce({
      status: 'PARTIAL',
      recipientCount: 3,
      emailSent: 2,
      smsSent: 0,
      failedCount: 1,
    });

    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Event update',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual({
      success: true,
      error: undefined,
      recipientCount: 3,
      emailSent: 2,
      smsSent: 0,
      failed: 1,
    });
  });

  it('P2002 on FAILED returns a retryable error and does not reuse the requestId', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.broadcastCreate.mockRejectedValueOnce({ code: 'P2002' });
    mocks.broadcastFindFirst.mockResolvedValueOnce({
      id: 'broadcast_1',
      status: 'FAILED',
      recipientCount: 4,
      emailSent: 0,
      smsSent: 0,
      failedCount: 4,
    });

    const result = await sendBroadcast({
      requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
      eventId: 'event_1',
      slug: 'example-conf',
      channel: 'EMAIL',
      subject: 'Event update',
      body: 'Hello',
      bodyFormat: 'plain',
      audience: { mode: 'segment' },
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('This broadcast failed to send. Try again.');
    expect(result.error).not.toMatch(/already being processed/i);
    expect(result.reuseRequestId).toBeFalsy();
    expect(result).toEqual({
      success: false,
      error: 'This broadcast failed to send. Try again.',
      recipientCount: 4,
      emailSent: 0,
      smsSent: 0,
      failed: 4,
    });
    expect(mocks.inngestSend).not.toHaveBeenCalled();
  });
});

describe('saved segment audience (#472)', () => {
  it('rejects a saved segment that is not owned by the event', async () => {
    mocks.savedSegmentFindMany.mockResolvedValue([]);

    await expect(
      sendBroadcast({
        requestId: 'c0ffee00-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Segment blast',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'saved_segment', savedSegmentId: 'seg_other' },
      })
    ).resolves.toEqual({
      success: false,
      error: 'The selected saved segment does not belong to this event',
    });
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it('resolves recipients via compileSegmentFilter (no ad-hoc ticket filters)', async () => {
    mocks.savedSegmentFindMany.mockResolvedValue([
      { id: 'seg_1', name: 'VIP confirmed' },
    ]);
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: 'seg_1',
      definition: {
        op: 'and',
        conditions: [
          { field: 'status', op: 'eq', value: 'CONFIRMED' },
          { field: 'ticketTypeId', op: 'eq', value: 'tt_vip' },
        ],
      },
    });
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
        ticketType: { roleKind: 'ATTENDEE', isVendor: false },
      },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'd00dfeed-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Segment blast',
        body: 'Hello VIP',
        bodyFormat: 'plain',
        audience: { mode: 'saved_segment', savedSegmentId: 'seg_1' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        recipientCount: 1,
        emailSent: 0,
        queued: true,
      })
    );

    expect(mocks.savedSegmentFindFirst).toHaveBeenCalledWith({
      where: { id: 'seg_1', eventId: 'event_1' },
      select: { id: true, definition: true },
    });
    // Where clause must come from the compiler + messageability allowlist.
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { eventId: 'event_1' },
            {
              AND: [{ status: 'CONFIRMED' }, { ticketTypeId: 'tt_vip' }],
            },
            {
              status: {
                in: ['PENDING', 'CONFIRMED', 'CHECKED_IN'],
              },
            },
          ],
        },
      })
    );
    expect(mocks.broadcastCreate.mock.calls[0]?.[0].data.audienceLabel).toBe(
      'Segment: VIP confirmed (1)'
    );
  });

  it('still enforces CommPreference opt-outs for saved-segment sends', async () => {
    mocks.savedSegmentFindMany.mockResolvedValue([
      { id: 'seg_1', name: 'All confirmed' },
    ]);
    mocks.savedSegmentFindFirst.mockResolvedValue({
      id: 'seg_1',
      definition: {
        op: 'and',
        conditions: [{ field: 'status', op: 'eq', value: 'CONFIRMED' }],
      },
    });
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Avery',
        lastName: 'Quinn',
        email: 'avery@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.commPreferenceFindMany.mockResolvedValue([
      { email: 'avery@example.com' },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'beadfeed-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'example-conf',
        channel: 'EMAIL',
        subject: 'Segment blast',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'saved_segment', savedSegmentId: 'seg_1' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: 'All matching recipients have opted out of event update emails',
      })
    );
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
