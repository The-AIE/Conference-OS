/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  broadcastFindUnique: vi.fn(),
  broadcastCreate: vi.fn(),
  broadcastUpdate: vi.fn(),
  broadcastUpdateMany: vi.fn(),
  broadcastRecipientFindMany: vi.fn(),
  broadcastRecipientFindFirst: vi.fn(),
  broadcastRecipientUpdateMany: vi.fn(),
  broadcastRecipientCreateMany: vi.fn(),
  broadcastRecipientCount: vi.fn(),
  transaction: vi.fn(),
  registrationFindMany: vi.fn(),
  volunteerSignupFindMany: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  commPreferenceFindUnique: vi.fn(),
  sendEmail: vi.fn(),
  sendSms: vi.fn(),
  notifySlackAnnouncement: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    broadcast: {
      findUnique: mocks.broadcastFindUnique,
      create: mocks.broadcastCreate,
      update: mocks.broadcastUpdate,
      updateMany: mocks.broadcastUpdateMany,
    },
    broadcastRecipient: {
      findMany: mocks.broadcastRecipientFindMany,
      findFirst: mocks.broadcastRecipientFindFirst,
      updateMany: mocks.broadcastRecipientUpdateMany,
      createMany: mocks.broadcastRecipientCreateMany,
      count: mocks.broadcastRecipientCount,
    },
    $transaction: (fn: (tx: unknown) => unknown) =>
      mocks.transaction(
        fn({
          broadcast: {
            create: mocks.broadcastCreate,
            update: mocks.broadcastUpdate,
            updateMany: mocks.broadcastUpdateMany,
          },
          broadcastRecipient: {
            createMany: mocks.broadcastRecipientCreateMany,
          },
        })
      ),
    registration: { findMany: mocks.registrationFindMany },
    volunteerSignup: { findMany: mocks.volunteerSignupFindMany },
    eventSponsor: { findMany: mocks.eventSponsorFindMany },
    eventIntegration: { findUnique: mocks.eventIntegrationFindUnique },
    commPreference: { findUnique: mocks.commPreferenceFindUnique },
  },
}));

vi.mock('@/lib/resend', () => ({
  sendEmail: mocks.sendEmail,
  resolveDefaultFrom: () =>
    process.env.RESEND_FROM_EMAIL?.trim() ||
    'Conference OS <noreply@conferenceos.app>',
}));

vi.mock('@/lib/twilio', () => ({
  sendSms: mocks.sendSms,
}));

vi.mock('@/lib/integrations/slack-notifications', () => ({
  notifySlackAnnouncement: mocks.notifySlackAnnouncement,
}));

vi.mock('@/lib/integrations/discord-notifications', () => ({
  notifyDiscordAnnouncement: mocks.notifyDiscordAnnouncement,
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

import {
  BROADCAST_DELIVERY_CHUNK_SIZE,
  BROADCAST_EMPTY_RECIPIENTS_ERROR,
  BROADCAST_RECIPIENT_CLAIM_STATUS,
  BROADCAST_SEND_RETRIES_EXHAUSTED_REASON,
  broadcastRecipientOwnershipToken,
  broadcastRecipientOwnershipTokenPrefix,
  claimBroadcastRecipient,
  deliverBroadcastRecipient,
  deliverPendingBroadcastChunk,
  failSendingBroadcastWithoutRecipients,
  failUnresolvedClaimedBroadcastRecipients,
  loadBroadcastDeliveryContext,
  persistBroadcastWithRecipients,
  rollupBroadcastDelivery,
  sendAndMarkBroadcastRecipient,
  tryFinalizeBroadcastDelivery,
  type BroadcastDeliveryContext,
  type PendingBroadcastDeliveryRow,
} from '@/lib/broadcast-delivery';

const context: BroadcastDeliveryContext = {
  broadcastId: 'broadcast_1',
  eventId: 'event_1',
  eventName: 'Example Conf',
  eventSlug: 'example-conf',
  audienceLabel: 'All classes (2)',
  subject: 'Event update',
  html: '<div>Hello</div>',
  text: 'Hello',
  from: '"Example Conf" <events@example.org>',
  smsText: 'Example Conf: Hello\nReply STOP to unsubscribe.',
  resendConfig: {
    replyTo: 'support@example.com',
    replyToVendor: 'vendors@example.com',
  },
};

function pendingRow(
  overrides: Partial<{
    id: string;
    registrationId: string | null;
    email: string | null;
    phone: string | null;
    channel: 'EMAIL' | 'SMS';
  }> = {}
) {
  return {
    id: 'br_1',
    registrationId: 'registration_1',
    email: 'ada@example.com',
    phone: null,
    channel: 'EMAIL' as const,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.broadcastCreate.mockResolvedValue({ id: 'broadcast_1' });
  mocks.broadcastUpdate.mockResolvedValue({});
  mocks.broadcastUpdateMany.mockResolvedValue({ count: 1 });
  mocks.broadcastRecipientUpdateMany.mockResolvedValue({ count: 1 });
  mocks.broadcastRecipientCreateMany.mockResolvedValue({ count: 1 });
  mocks.broadcastRecipientFindFirst.mockResolvedValue({ id: 'owned' });
  mocks.broadcastRecipientCount.mockResolvedValue(0);
  mocks.transaction.mockImplementation(async (value: unknown) => value);
  mocks.registrationFindMany.mockResolvedValue([]);
  mocks.volunteerSignupFindMany.mockResolvedValue([]);
  mocks.eventSponsorFindMany.mockResolvedValue([]);
  mocks.eventIntegrationFindUnique.mockResolvedValue(null);
  mocks.commPreferenceFindUnique.mockResolvedValue(null);
  mocks.sendEmail.mockResolvedValue({ success: true });
  mocks.sendSms.mockResolvedValue({ success: true });
  mocks.notifySlackAnnouncement.mockResolvedValue({ success: true });
  mocks.notifyDiscordAnnouncement.mockResolvedValue({ success: true });
});

describe('loadBroadcastDeliveryContext', () => {
  it('no-ops when the broadcast is not SENDING', async () => {
    mocks.broadcastFindUnique.mockResolvedValue({
      id: 'broadcast_1',
      status: 'SENT',
      channel: 'EMAIL',
      subject: 'Done',
      body: 'Hello',
      smsBody: null,
      audienceLabel: 'All',
      eventId: 'event_1',
      event: { id: 'event_1', name: 'Example Conf', slug: 'example-conf' },
    });

    await expect(loadBroadcastDeliveryContext('broadcast_1')).resolves.toEqual({
      ok: false,
      skipped: true,
      reason: 'not_sending',
    });
  });

  it('re-runs prepareEmailContent on stored HTML body', async () => {
    mocks.broadcastFindUnique.mockResolvedValue({
      id: 'broadcast_1',
      status: 'SENDING',
      channel: 'EMAIL',
      subject: 'Event update',
      body: '<h2>Doors open</h2><p>Hello <strong>Ada</strong></p>',
      smsBody: null,
      audienceLabel: 'All classes (1)',
      eventId: 'event_1',
      event: { id: 'event_1', name: 'Example Conf', slug: 'example-conf' },
    });

    const loaded = await loadBroadcastDeliveryContext('broadcast_1');
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.context.text).toContain('Doors open');
    expect(loaded.context.text).toContain('Hello Ada');
    expect(loaded.context.html).toContain('<h2>Doors open</h2>');
  });

  describe('From address', () => {
    const originalFromEmail = process.env.RESEND_FROM_EMAIL;
    const sendingBroadcast = {
      id: 'broadcast_1',
      status: 'SENDING',
      channel: 'EMAIL',
      subject: 'Event update',
      body: 'Hello',
      smsBody: null,
      audienceLabel: 'All classes (1)',
      eventId: 'event_1',
      event: { id: 'event_1', name: 'Example Conf', slug: 'example-conf' },
    };

    afterEach(() => {
      if (originalFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
      else process.env.RESEND_FROM_EMAIL = originalFromEmail;
    });

    it('sends from the RESEND_FROM_EMAIL address, not a hard-coded domain', async () => {
      process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';
      mocks.broadcastFindUnique.mockResolvedValue(sendingBroadcast);
      mocks.eventIntegrationFindUnique.mockResolvedValue(null);

      const loaded = await loadBroadcastDeliveryContext('broadcast_1');
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.context.from).toBe('"Example Conf" <events@example.org>');
    });

    it('prefers the event Resend integration From', async () => {
      process.env.RESEND_FROM_EMAIL = 'Example Org <events@example.org>';
      mocks.broadcastFindUnique.mockResolvedValue(sendingBroadcast);
      mocks.eventIntegrationFindUnique.mockResolvedValue({
        config: { fromEmail: 'hello@example.com', fromName: 'Conf Team' },
      });

      const loaded = await loadBroadcastDeliveryContext('broadcast_1');
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.context.from).toBe('"Conf Team" <hello@example.com>');
      expect(mocks.eventIntegrationFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            eventId_integrationId: {
              eventId: 'event_1',
              integrationId: 'resend',
            },
          },
        })
      );
    });

    it('falls back to the default when the integration lookup fails', async () => {
      process.env.RESEND_FROM_EMAIL = 'events@example.org';
      mocks.broadcastFindUnique.mockResolvedValue(sendingBroadcast);
      mocks.eventIntegrationFindUnique.mockRejectedValue(new Error('db down'));

      const loaded = await loadBroadcastDeliveryContext('broadcast_1');
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.context.from).toBe('"Example Conf" <events@example.org>');
    });
  });
});

describe('deliverPendingBroadcastChunk', () => {
  it('queries only PENDING rows and never passes already-SENT recipients to sendEmail', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      pendingRow({ id: 'br_pending', email: 'grace@example.com' }),
    ]);
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_1',
        ticketType: { roleKind: 'ATTENDEE', isVendor: false },
      },
    ]);

    await expect(
      deliverPendingBroadcastChunk(context)
    ).resolves.toEqual({ processed: 1 });

    expect(mocks.broadcastRecipientFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { broadcastId: 'broadcast_1', status: 'PENDING' },
        take: BROADCAST_DELIVERY_CHUNK_SIZE,
      })
    );
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'grace@example.com' })
    );
  });

  it('crash-resume: already-SENT rows are not in the PENDING page and are never sent', async () => {
    // Half the rows were marked SENT before this chunk (crash mid-loop).
    // The worker must re-query status PENDING, not a start-of-run snapshot.
    const halfSentRows = [
      {
        ...pendingRow({
          id: 'br_sent',
          registrationId: 'registration_1',
          email: 'ada@example.com',
        }),
        status: 'SENT' as const,
      },
      {
        ...pendingRow({
          id: 'br_remaining',
          registrationId: 'registration_2',
          email: 'grace@example.com',
        }),
        status: 'PENDING' as const,
      },
    ];
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { status?: string } }) =>
        halfSentRows.filter((row) => row.status === args.where?.status)
    );
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_2',
        ticketType: { roleKind: 'ATTENDEE', isVendor: false },
      },
    ]);

    await deliverPendingBroadcastChunk(context);

    expect(mocks.broadcastRecipientFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { broadcastId: 'broadcast_1', status: 'PENDING' },
      })
    );
    const sentTo = mocks.sendEmail.mock.calls.map(
      (call: unknown[]) => (call[0] as { to: string }).to
    );
    expect(sentTo).toEqual(['grace@example.com']);
    expect(sentTo).not.toContain('ada@example.com');
    expect(mocks.sendSms).not.toHaveBeenCalled();
  });

  it('routes reply-to from registration.ticketType roleKind (#48)', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      pendingRow({
        registrationId: 'registration_vendor',
        email: 'vendor@example.com',
      }),
    ]);
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_vendor',
        ticketType: { roleKind: 'VENDOR', isVendor: true },
      },
    ]);

    await deliverPendingBroadcastChunk(context);

    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'vendor@example.com',
        replyTo: 'vendors@example.com',
      })
    );
  });

  it('defaults reply-to roleKind to ATTENDEE when registrationId is null', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      pendingRow({
        registrationId: null,
        email: 'sponsor@example.com',
      }),
    ]);

    await deliverPendingBroadcastChunk(context);

    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sponsor@example.com',
        replyTo: 'support@example.com',
      })
    );
  });

  it('routes volunteer (null registrationId) reply-to via original VOLUNTEER roleKind', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      pendingRow({
        id: 'br_volunteer',
        registrationId: null,
        email: 'volunteer@example.com',
      }),
    ]);
    mocks.volunteerSignupFindMany.mockResolvedValue([
      { email: 'volunteer@example.com' },
    ]);
    const volunteerContext = {
      ...context,
      resendConfig: {
        ...context.resendConfig,
        replyToVolunteer: 'volunteers@example.com',
      },
    };

    await deliverPendingBroadcastChunk(volunteerContext);

    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'volunteer@example.com',
        replyTo: 'volunteers@example.com',
      })
    );
  });

  it('keeps ATTENDEE reply-to when a volunteer email is also a sponsor (dedupe prefers sponsor)', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      pendingRow({
        id: 'br_both',
        registrationId: null,
        email: 'both@example.com',
      }),
    ]);
    mocks.volunteerSignupFindMany.mockResolvedValue([
      { email: 'both@example.com' },
    ]);
    mocks.eventSponsorFindMany.mockResolvedValue([
      {
        sponsor: {
          contactEmail: 'both@example.com',
          contacts: [],
        },
      },
    ]);

    await deliverPendingBroadcastChunk(context);

    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'both@example.com',
        replyTo: 'support@example.com',
      })
    );
  });
});

describe('rollupBroadcastDelivery', () => {
  it('all-sent rollup is computed from ALL rows and notifies', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      { channel: 'EMAIL', status: 'SENT' },
      { channel: 'SMS', status: 'SENT' },
    ]);

    await expect(rollupBroadcastDelivery(context)).resolves.toEqual({
      emailSent: 1,
      smsSent: 1,
      failed: 0,
      status: 'SENT',
      notified: true,
    });
    expect(mocks.broadcastUpdateMany).toHaveBeenCalledWith({
      where: { id: 'broadcast_1', status: 'SENDING' },
      data: expect.objectContaining({
        emailSent: 1,
        smsSent: 1,
        failedCount: 0,
        status: 'SENT',
      }),
    });
    expect(mocks.notifySlackAnnouncement).toHaveBeenCalledOnce();
    expect(mocks.notifyDiscordAnnouncement).toHaveBeenCalledOnce();
  });

  it('partial rollup uses previously SENT rows plus this-run FAILED, not this-run only', async () => {
    // Half the rows were SENT in an earlier chunk; this run only saw FAILED.
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      { channel: 'EMAIL', status: 'SENT' },
      { channel: 'EMAIL', status: 'FAILED' },
    ]);

    await expect(rollupBroadcastDelivery(context)).resolves.toEqual({
      emailSent: 1,
      smsSent: 0,
      failed: 1,
      status: 'PARTIAL',
      notified: true,
    });
  });

  it('all-failed rollup does not notify', async () => {
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      { channel: 'EMAIL', status: 'FAILED' },
      { channel: 'SMS', status: 'FAILED' },
    ]);

    await expect(rollupBroadcastDelivery(context)).resolves.toEqual({
      emailSent: 0,
      smsSent: 0,
      failed: 2,
      status: 'FAILED',
      notified: false,
    });
    expect(mocks.notifySlackAnnouncement).not.toHaveBeenCalled();
    expect(mocks.notifyDiscordAnnouncement).not.toHaveBeenCalled();
  });
});

describe('atomic per-row claim', () => {
  it('sends exactly once when two invocations race on the same PENDING row', async () => {
    const claimed = new Set<string>();
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string };
        data?: { claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && args.where.id) {
          if (claimed.has(args.where.id)) return { count: 0 };
          claimed.add(args.where.id);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    mocks.broadcastRecipientFindFirst.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string; claimedByStepId?: string };
      }) => {
        const id = args.where?.id;
        if (
          typeof id === 'string' &&
          claimed.has(id) &&
          claimedByStepId.get(id) === args.where?.claimedByStepId &&
          args.where?.status === BROADCAST_RECIPIENT_CLAIM_STATUS
        ) {
          return { id };
        }
        return null;
      }
    );

    const row: PendingBroadcastDeliveryRow = {
      id: 'br_race',
      registrationId: 'registration_1',
      email: 'ada@example.com',
      phone: null,
      channel: 'EMAIL',
      roleKind: 'ATTENDEE',
    };

    const [first, second] = await Promise.all([
      deliverBroadcastRecipient(context, row),
      deliverBroadcastRecipient(context, row),
    ]);

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'ada@example.com' })
    );
    const outcomes = [first, second];
    expect(outcomes.filter((o) => o.skipped)).toHaveLength(1);
    expect(outcomes.filter((o) => o.success && !o.skipped)).toHaveLength(1);
    expect(claimed.has('br_race')).toBe(true);
    expect(BROADCAST_RECIPIENT_CLAIM_STATUS).toBe('SCHEDULED');
  });

  it('a second combined deliver skips after claim; sendAndMark still delivers the claimed row', async () => {
    const statusById = new Map<string, string>([['br_claimed', 'PENDING']]);
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: {
          id?: string | { in?: string[] };
          status?: string;
          registrationId?: string | null;
        };
        data?: { status?: string; claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && typeof args.where.id === 'string') {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        if (args.data?.status) {
          statusById.set('br_claimed', args.data.status);
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    mocks.broadcastRecipientFindFirst.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string; claimedByStepId?: string };
      }) => {
        const id = args.where?.id;
        if (
          typeof id === 'string' &&
          statusById.get(id) === args.where?.status &&
          claimedByStepId.get(id) === args.where?.claimedByStepId
        ) {
          return { id };
        }
        return null;
      }
    );

    const row: PendingBroadcastDeliveryRow = {
      id: 'br_claimed',
      registrationId: 'registration_1',
      email: 'ada@example.com',
      phone: null,
      channel: 'EMAIL',
      roleKind: 'ATTENDEE',
    };

    await expect(
      claimBroadcastRecipient(row.id, 'claim-broadcast_1-br_claimed', 'run_1')
    ).resolves.toBe(true);
    expect(statusById.get('br_claimed')).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);

    const skipped = await deliverBroadcastRecipient(context, row);
    expect(skipped).toEqual({
      id: 'br_claimed',
      success: false,
      skipped: true,
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();

    const ownershipToken = broadcastRecipientOwnershipToken(
      'run_1',
      'claim-broadcast_1-br_claimed'
    );
    await expect(
      sendAndMarkBroadcastRecipient(context, row, ownershipToken)
    ).resolves.toEqual({
      id: 'br_claimed',
      success: true,
      skipped: false,
    });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(statusById.get('br_claimed')).toBe('SENT');
  });

  it('sendAndMark skips the provider when the row is already SENT', async () => {
    mocks.broadcastRecipientFindFirst.mockResolvedValueOnce(null);
    const row: PendingBroadcastDeliveryRow = {
      id: 'br_already_sent',
      registrationId: 'registration_1',
      email: 'ada@example.com',
      phone: null,
      channel: 'EMAIL',
      roleKind: 'ATTENDEE',
    };

    await expect(
      sendAndMarkBroadcastRecipient(
        context,
        row,
        broadcastRecipientOwnershipToken('run_replay', 'claim-step')
      )
    ).resolves.toEqual({
      id: 'br_already_sent',
      success: false,
      skipped: true,
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.broadcastRecipientFindFirst).toHaveBeenCalledWith({
      where: {
        id: 'br_already_sent',
        status: BROADCAST_RECIPIENT_CLAIM_STATUS,
        claimedByStepId: broadcastRecipientOwnershipToken(
          'run_replay',
          'claim-step'
        ),
      },
      select: { id: true },
    });
  });

  it('sendAndMark skips the provider when the ownership token does not match', async () => {
    mocks.broadcastRecipientFindFirst.mockResolvedValueOnce(null);
    const row: PendingBroadcastDeliveryRow = {
      id: 'br_other_run',
      registrationId: 'registration_1',
      email: 'ada@example.com',
      phone: null,
      channel: 'EMAIL',
      roleKind: 'ATTENDEE',
    };

    await expect(
      sendAndMarkBroadcastRecipient(
        context,
        row,
        broadcastRecipientOwnershipToken('run_b', 'claim-step')
      )
    ).resolves.toEqual({
      id: 'br_other_run',
      success: false,
      skipped: true,
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.sendSms).not.toHaveBeenCalled();
  });

  it('uncheckpointed claim retry with the same run id still returns true', async () => {
    const statusById = new Map<string, string>([['br_retry', 'PENDING']]);
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string };
        data?: { status?: string; claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && typeof args.where.id === 'string') {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    mocks.broadcastRecipientFindFirst.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string; claimedByStepId?: string };
      }) => {
        const id = args.where?.id;
        if (
          typeof id === 'string' &&
          statusById.get(id) === args.where?.status &&
          claimedByStepId.get(id) === args.where?.claimedByStepId
        ) {
          return { id };
        }
        return null;
      }
    );

    const stepId = 'claim-broadcast_1-br_retry';
    const runId = 'run_retry';
    await expect(
      claimBroadcastRecipient('br_retry', stepId, runId)
    ).resolves.toBe(true);
    expect(statusById.get('br_retry')).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(claimedByStepId.get('br_retry')).toBe(
      broadcastRecipientOwnershipToken(runId, stepId)
    );

    await expect(
      claimBroadcastRecipient('br_retry', stepId, runId)
    ).resolves.toBe(true);
    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledTimes(2);
    expect(mocks.broadcastRecipientFindFirst).toHaveBeenCalledTimes(1);
    expect(statusById.get('br_retry')).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
  });

  it('a different step id cannot claim an already-SCHEDULED row', async () => {
    const statusById = new Map<string, string>([['br_taken', 'PENDING']]);
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string };
        data?: { status?: string; claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && typeof args.where.id === 'string') {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    mocks.broadcastRecipientFindFirst.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string; claimedByStepId?: string };
      }) => {
        const id = args.where?.id;
        if (
          typeof id === 'string' &&
          statusById.get(id) === args.where?.status &&
          claimedByStepId.get(id) === args.where?.claimedByStepId
        ) {
          return { id };
        }
        return null;
      }
    );

    await expect(
      claimBroadcastRecipient('br_taken', 'claim-owner-a', 'run_shared')
    ).resolves.toBe(true);
    await expect(
      claimBroadcastRecipient('br_taken', 'claim-owner-b', 'run_shared')
    ).resolves.toBe(false);
    expect(claimedByStepId.get('br_taken')).toBe(
      broadcastRecipientOwnershipToken('run_shared', 'claim-owner-a')
    );
    expect(statusById.get('br_taken')).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
  });

  it("a second function run cannot self-recognize another run's claim", async () => {
    const statusById = new Map<string, string>([['br_rerun', 'PENDING']]);
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string };
        data?: { status?: string; claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && typeof args.where.id === 'string') {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    mocks.broadcastRecipientFindFirst.mockImplementation(
      async (args: {
        where?: { id?: string; status?: string; claimedByStepId?: string };
      }) => {
        const id = args.where?.id;
        if (
          typeof id === 'string' &&
          statusById.get(id) === args.where?.status &&
          claimedByStepId.get(id) === args.where?.claimedByStepId
        ) {
          return { id };
        }
        return null;
      }
    );

    const stepId = 'claim-broadcast_1-br_rerun';
    await expect(
      claimBroadcastRecipient('br_rerun', stepId, 'run-original')
    ).resolves.toBe(true);
    await expect(
      claimBroadcastRecipient('br_rerun', stepId, 'run-operator-rerun')
    ).resolves.toBe(false);
    expect(claimedByStepId.get('br_rerun')).toBe(
      broadcastRecipientOwnershipToken('run-original', stepId)
    );
    expect(statusById.get('br_rerun')).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(mocks.broadcastRecipientFindFirst).toHaveBeenCalledWith({
      where: {
        id: 'br_rerun',
        status: BROADCAST_RECIPIENT_CLAIM_STATUS,
        claimedByStepId: broadcastRecipientOwnershipToken(
          'run-operator-rerun',
          stepId
        ),
      },
      select: { id: true },
    });
  });
});

describe('sendAndMarkBroadcastRecipient SMS consent', () => {
  const ownershipToken = broadcastRecipientOwnershipToken(
    'run_sms',
    'claim-step'
  );

  function claimedSmsRow(
    overrides: Partial<PendingBroadcastDeliveryRow> = {}
  ): PendingBroadcastDeliveryRow {
    return {
      id: 'br_sms',
      registrationId: 'registration_1',
      email: 'ada@example.com',
      phone: '+19195550123',
      channel: 'SMS',
      roleKind: 'ATTENDEE',
      ...overrides,
    };
  }

  it('does not sendSms when the recipient opted out of SMS after enqueue', async () => {
    mocks.commPreferenceFindUnique.mockResolvedValue({ optedIn: false });
    const row = claimedSmsRow();

    await expect(
      sendAndMarkBroadcastRecipient(context, row, ownershipToken)
    ).resolves.toEqual({
      id: 'br_sms',
      success: false,
      skipped: false,
    });

    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        broadcastId: 'broadcast_1',
        registrationId: 'registration_1',
        channel: 'SMS',
      },
      data: {
        status: 'FAILED',
        error: 'Recipient opted out of SMS',
      },
    });
    expect(mocks.commPreferenceFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          email_channel_category: {
            email: 'ada@example.com',
            channel: 'sms',
            category: 'event_updates',
          },
        },
      })
    );
  });

  it('sends SMS when the recipient is still opted in', async () => {
    mocks.commPreferenceFindUnique.mockResolvedValue({ optedIn: true });
    const row = claimedSmsRow();

    await expect(
      sendAndMarkBroadcastRecipient(context, row, ownershipToken)
    ).resolves.toEqual({
      id: 'br_sms',
      success: true,
      skipped: false,
    });

    expect(mocks.sendSms).toHaveBeenCalledWith({
      to: '+19195550123',
      body: context.smsText,
    });
    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        broadcastId: 'broadcast_1',
        registrationId: 'registration_1',
        channel: 'SMS',
      },
      data: {
        status: 'SENT',
        error: null,
      },
    });
  });
});

describe('persistBroadcastWithRecipients', () => {
  it('creates the broadcast and recipient rows in one transaction', async () => {
    await expect(
      persistBroadcastWithRecipients(
        {
          requestId: 'req-1',
          eventId: 'event_1',
          channel: 'EMAIL',
          subject: 'Hello',
          body: 'Hello',
          smsBody: null,
          audience: {},
          audienceLabel: 'All',
          recipientCount: 1,
          createdBy: 'admin@example.com',
        },
        [
          {
            registrationId: 'registration_1',
            name: 'Ada',
            email: 'ada@example.com',
            channel: 'EMAIL',
          },
        ]
      )
    ).resolves.toEqual({ id: 'broadcast_1' });

    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.broadcastCreate).toHaveBeenCalledOnce();
    expect(mocks.broadcastRecipientCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          broadcastId: 'broadcast_1',
          email: 'ada@example.com',
          channel: 'EMAIL',
        }),
      ],
    });
    expect(mocks.broadcastUpdate).not.toHaveBeenCalled();
  });
});

describe('failSendingBroadcastWithoutRecipients', () => {
  it('marks SENDING FAILED when there are no recipient rows', async () => {
    mocks.broadcastRecipientCount.mockResolvedValueOnce(0);

    await expect(
      failSendingBroadcastWithoutRecipients('broadcast_1', 4)
    ).resolves.toBe(true);

    expect(mocks.broadcastUpdateMany).toHaveBeenCalledWith({
      where: { id: 'broadcast_1', status: 'SENDING' },
      data: expect.objectContaining({
        status: 'FAILED',
        failedCount: 4,
        emailSent: 0,
        smsSent: 0,
      }),
    });
    expect(BROADCAST_EMPTY_RECIPIENTS_ERROR).toContain('no recipient rows');
  });

  it('does not mark FAILED when recipient rows exist', async () => {
    mocks.broadcastRecipientCount.mockResolvedValueOnce(2);

    await expect(
      failSendingBroadcastWithoutRecipients('broadcast_1', 2)
    ).resolves.toBe(false);
    expect(mocks.broadcastUpdateMany).not.toHaveBeenCalled();
  });
});

describe('failUnresolvedClaimedBroadcastRecipients', () => {
  it('transitions SCHEDULED rows owned by the failed run to FAILED and leaves SENT alone', async () => {
    mocks.broadcastRecipientUpdateMany.mockResolvedValueOnce({ count: 1 });

    await expect(
      failUnresolvedClaimedBroadcastRecipients(
        'broadcast_1',
        ['br_stuck', 'br_sent'],
        'run_exhausted',
        'provider down'
      )
    ).resolves.toBe(1);

    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        broadcastId: 'broadcast_1',
        id: { in: ['br_stuck', 'br_sent'] },
        status: BROADCAST_RECIPIENT_CLAIM_STATUS,
        claimedByStepId: {
          startsWith: broadcastRecipientOwnershipTokenPrefix('run_exhausted'),
        },
      },
      data: {
        status: 'FAILED',
        error: 'provider down',
      },
    });
  });

  it('uses the exhausted-retries reason when none is provided', async () => {
    mocks.broadcastRecipientUpdateMany.mockResolvedValueOnce({ count: 0 });

    await failUnresolvedClaimedBroadcastRecipients(
      'broadcast_1',
      ['br_1'],
      'run_exhausted'
    );

    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          claimedByStepId: {
            startsWith: broadcastRecipientOwnershipTokenPrefix('run_exhausted'),
          },
        }),
        data: {
          status: 'FAILED',
          error: BROADCAST_SEND_RETRIES_EXHAUSTED_REASON,
        },
      })
    );
  });

  it('does not fail any rows when the original failed run id is missing', async () => {
    await expect(
      failUnresolvedClaimedBroadcastRecipients('broadcast_1', ['br_1'], '')
    ).resolves.toBe(0);
    expect(mocks.broadcastRecipientUpdateMany).not.toHaveBeenCalled();
  });
});

describe('tryFinalizeBroadcastDelivery race', () => {
  it('applies the SENDING → terminal transition exactly once', async () => {
    mocks.broadcastRecipientCount.mockResolvedValue(0);
    mocks.broadcastRecipientFindMany.mockResolvedValue([
      { channel: 'EMAIL', status: 'SENT' },
      { channel: 'EMAIL', status: 'SENT' },
    ]);
    let applied = false;
    mocks.broadcastUpdateMany.mockImplementation(async () => {
      if (applied) return { count: 0 };
      applied = true;
      return { count: 1 };
    });

    const [first, second] = await Promise.all([
      tryFinalizeBroadcastDelivery(context),
      tryFinalizeBroadcastDelivery(context),
    ]);

    expect(mocks.broadcastUpdateMany).toHaveBeenCalledTimes(2);
    expect(mocks.broadcastUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'broadcast_1', status: 'SENDING' },
      })
    );
    const results = [first, second];
    expect(results.filter((r) => r.finalized)).toHaveLength(1);
    expect(
      results.filter((r) => !r.finalized && 'skipped' in r && r.skipped === 'already_finalized')
    ).toHaveLength(1);
    expect(mocks.notifySlackAnnouncement).toHaveBeenCalledOnce();
    expect(mocks.notifyDiscordAnnouncement).toHaveBeenCalledOnce();
  });

  it('does not finalize while PENDING or claimed-unresolved rows remain', async () => {
    mocks.broadcastRecipientCount.mockResolvedValue(2);

    await expect(tryFinalizeBroadcastDelivery(context)).resolves.toEqual({
      finalized: false,
      remaining: 2,
    });
    expect(mocks.broadcastUpdateMany).not.toHaveBeenCalled();
    expect(mocks.notifySlackAnnouncement).not.toHaveBeenCalled();
  });
});
