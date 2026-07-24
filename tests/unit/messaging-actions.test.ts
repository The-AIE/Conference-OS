/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindFirst: vi.fn(),
  ticketTypeFindMany: vi.fn(),
  registrationFindMany: vi.fn(),
  savedSegmentFindFirst: vi.fn(),
  savedSegmentFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  broadcastCreate: vi.fn(),
  broadcastFindFirst: vi.fn(),
  broadcastUpdate: vi.fn(),
  broadcastRecipientCreateMany: vi.fn(),
  broadcastRecipientUpdateMany: vi.fn(),
  commPreferenceFindMany: vi.fn(),
  sendEmail: vi.fn(),
  notifySlackAnnouncement: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requireAdmin: mocks.requireAdmin,
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findFirst: mocks.eventFindFirst },
    ticketType: { findMany: mocks.ticketTypeFindMany },
    registration: { findMany: mocks.registrationFindMany },
    savedSegment: {
      findFirst: mocks.savedSegmentFindFirst,
      findMany: mocks.savedSegmentFindMany,
    },
    eventIntegration: { findUnique: mocks.eventIntegrationFindUnique },
    broadcast: {
      create: mocks.broadcastCreate,
      findFirst: mocks.broadcastFindFirst,
      update: mocks.broadcastUpdate,
    },
    broadcastRecipient: {
      createMany: mocks.broadcastRecipientCreateMany,
      updateMany: mocks.broadcastRecipientUpdateMany,
    },
    commPreference: {
      findMany: mocks.commPreferenceFindMany,
    },
  },
}));

vi.mock('@/lib/resend', () => ({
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

import {
  sendBroadcast,
  sendTestBroadcast,
} from '@/app/(admin)/organizer/events/[slug]/messaging/actions';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue('admin_1');
  mocks.getCurrentUser.mockResolvedValue({
    id: 'admin_1',
    email: 'admin@example.com',
  });
  mocks.eventFindFirst.mockResolvedValue({
    id: 'event_1',
    name: 'All Things AI',
    slug: 'all-things-ai',
  });
  mocks.ticketTypeFindMany.mockResolvedValue([]);
  mocks.registrationFindMany.mockResolvedValue([]);
  mocks.savedSegmentFindFirst.mockResolvedValue(null);
  mocks.savedSegmentFindMany.mockResolvedValue([]);
  mocks.broadcastCreate.mockResolvedValue({ id: 'broadcast_1' });
  mocks.broadcastFindFirst.mockResolvedValue(null);
  mocks.broadcastUpdate.mockResolvedValue({});
  mocks.broadcastRecipientCreateMany.mockResolvedValue({ count: 0 });
  mocks.broadcastRecipientUpdateMany.mockResolvedValue({ count: 1 });
  mocks.commPreferenceFindMany.mockResolvedValue([]);
  mocks.eventIntegrationFindUnique.mockResolvedValue(null);
  mocks.notifySlackAnnouncement.mockResolvedValue({ success: true });
  mocks.sendEmail.mockResolvedValue({ success: true });
});

describe('messaging test delivery', () => {
  it('authorizes first and resolves the destination from the current admin', async () => {
    const result = await sendTestBroadcast({
      eventId: 'event_1',
      slug: 'all-things-ai',
      subject: 'Doors open',
      body:
        '<p onclick="alert(1)">Hello <strong>team</strong></p>' +
        '<script>alert(1)</script>',
      bodyFormat: 'html',
      to: 'attacker@example.com',
    } as Parameters<typeof sendTestBroadcast>[0] & { to: string });

    expect(result).toEqual({ success: true });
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

  it('fails closed when the signed-in account has no email address', async () => {
    mocks.getCurrentUser.mockResolvedValue({ id: 'admin_1' });

    await expect(
      sendTestBroadcast({
        eventId: 'event_1',
        slug: 'all-things-ai',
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
        slug: 'all-things-ai',
        subject: 'Doors open',
        body: '<p>Hello</p>',
        bodyFormat: 'html',
      })
    ).resolves.toEqual({ success: false, error: 'Event not found' });
    expect(mocks.eventFindFirst).toHaveBeenCalledWith({
      where: { id: 'event_other', slug: 'all-things-ai' },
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
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);

    await expect(
      sendBroadcast({
        requestId: '9a9e8fb4-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'all-things-ai',
        channel: 'EMAIL',
        subject: 'Event update',
        body:
          '<h2>Doors open</h2><p onclick="bad()">Hello <strong>Ada</strong></p>' +
          '<script>alert(1)</script>',
        bodyFormat: 'html',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        recipientCount: 1,
        emailSent: 1,
      })
    );

    const stored = mocks.broadcastCreate.mock.calls[0]?.[0].data.body;
    expect(stored).toBe(
      '<h2>Doors open</h2><p>Hello <strong>Ada</strong></p>'
    );
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        text: 'Doors open\n\nHello Ada',
      })
    );
    expect(mocks.notifySlackAnnouncement).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'Doors open\n\nHello Ada' })
    );
  });

  it('routes reply-to from recipient ticket roleKind (#48)', async () => {
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        replyTo: 'support@example.com',
        replyToVendor: 'vendors@example.com',
      },
    });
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
        slug: 'all-things-ai',
        channel: 'EMAIL',
        subject: 'Vendor ops',
        body: 'Hello vendor',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        emailSent: 1,
      })
    );

    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'vendor@example.com',
        replyTo: 'vendors@example.com',
      })
    );
  });

  it('skips recipients who opted out of email event_updates (#50)', async () => {
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        phone: null,
        smsConsent: false,
      },
      {
        id: 'registration_2',
        firstName: 'Grace',
        lastName: 'Hopper',
        email: 'grace@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.commPreferenceFindMany.mockResolvedValue([
      { email: 'ada@example.com' },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'a1b2c3d4-5e6f-4789-a012-3456789abcde',
        eventId: 'event_1',
        slug: 'all-things-ai',
        channel: 'EMAIL',
        subject: 'Event update',
        body: 'Hello',
        bodyFormat: 'plain',
        audience: { mode: 'segment' },
      })
    ).resolves.toEqual(
      expect.objectContaining({
        success: true,
        emailSent: 1,
      })
    );

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'grace@example.com' })
    );
    expect(mocks.broadcastRecipientCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          email: 'grace@example.com',
          channel: 'EMAIL',
        }),
      ],
    });
  });
});

describe('saved segment audience (#472)', () => {
  it('rejects a saved segment that is not owned by the event', async () => {
    mocks.savedSegmentFindMany.mockResolvedValue([]);

    await expect(
      sendBroadcast({
        requestId: 'c0ffee00-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'all-things-ai',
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
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        phone: null,
        smsConsent: false,
        ticketType: { roleKind: 'ATTENDEE', isVendor: false },
      },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'd00dfeed-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'all-things-ai',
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
        emailSent: 1,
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
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        phone: null,
        smsConsent: false,
      },
    ]);
    mocks.commPreferenceFindMany.mockResolvedValue([
      { email: 'ada@example.com' },
    ]);

    await expect(
      sendBroadcast({
        requestId: 'beadfeed-5e31-4df1-b88f-86de77e4e0ea',
        eventId: 'event_1',
        slug: 'all-things-ai',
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
