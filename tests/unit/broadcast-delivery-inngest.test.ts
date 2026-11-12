/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  broadcastFindUnique: vi.fn(),
  broadcastUpdate: vi.fn(),
  broadcastUpdateMany: vi.fn(),
  broadcastRecipientFindMany: vi.fn(),
  broadcastRecipientFindFirst: vi.fn(),
  broadcastRecipientUpdateMany: vi.fn(),
  broadcastRecipientCount: vi.fn(),
  registrationFindMany: vi.fn(),
  volunteerSignupFindMany: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  sendEmail: vi.fn(),
  sendSms: vi.fn(),
  notifySlackAnnouncement: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  revalidatePath: vi.fn(),
  createFunction: vi.fn(
    (config: unknown, handler: unknown) => ({ config, handler })
  ),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    broadcast: {
      findUnique: mocks.broadcastFindUnique,
      update: mocks.broadcastUpdate,
      updateMany: mocks.broadcastUpdateMany,
    },
    broadcastRecipient: {
      findMany: mocks.broadcastRecipientFindMany,
      findFirst: mocks.broadcastRecipientFindFirst,
      updateMany: mocks.broadcastRecipientUpdateMany,
      count: mocks.broadcastRecipientCount,
    },
    registration: { findMany: mocks.registrationFindMany },
    volunteerSignup: { findMany: mocks.volunteerSignupFindMany },
    eventSponsor: { findMany: mocks.eventSponsorFindMany },
    eventIntegration: { findUnique: mocks.eventIntegrationFindUnique },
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

vi.mock('@/inngest/client', () => ({
  inngest: { createFunction: mocks.createFunction },
}));

import {
  BROADCAST_CHUNK_DELIVER,
  BROADCAST_DELIVERY_CHUNK_SIZE,
  BROADCAST_RECIPIENT_CLAIM_STATUS,
  broadcastRecipientOwnershipToken,
  broadcastRecipientOwnershipTokenPrefix,
  claimBroadcastRecipient,
  chunkBroadcastRecipientIds,
} from '@/lib/broadcast-delivery';
import {
  broadcastChunkDelivery,
  broadcastDelivery,
  broadcastRecipientClaimStepId,
  broadcastRecipientSendStepId,
  originalFailedRunIdFromFailureEvent,
  runBroadcastChunkDelivery,
  runBroadcastChunkDeliveryOnFailure,
  runBroadcastDelivery,
  type BroadcastDeliveryStepRunner,
} from '@/inngest/broadcast-delivery';

const rowR = {
  id: 'br_r',
  registrationId: 'registration_r',
  email: 'r@example.com',
  phone: null,
  channel: 'EMAIL' as const,
};

const rowS = {
  id: 'br_s',
  registrationId: 'registration_s',
  email: 's@example.com',
  phone: null,
  channel: 'EMAIL' as const,
};

/** Stand-in for Inngest `BaseContext.runId` — stable within one function run. */
const CHUNK_RUN_ID = 'run_chunk_1';

function createMemoizingStep(): {
  step: BroadcastDeliveryStepRunner;
  invocations: string[];
  sentEvents: { id: string; payload: unknown }[];
} {
  const memo = new Map<string, unknown>();
  const invocations: string[] = [];
  const sentEvents: { id: string; payload: unknown }[] = [];
  return {
    invocations,
    sentEvents,
    step: {
      async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
        if (memo.has(id)) {
          return memo.get(id) as T;
        }
        invocations.push(id);
        const result = await fn();
        memo.set(id, result);
        return result;
      },
      async sendEvent(id: string, payload: unknown) {
        invocations.push(id);
        sentEvents.push({ id, payload });
        return { ids: [] };
      },
    },
  };
}

describe('broadcast recipient step ids', () => {
  it('sanitizes characters Inngest step ids do not allow', () => {
    expect(broadcastRecipientClaimStepId('bcast:1', 'row/2')).toBe(
      'claim-bcast_1-row_2'
    );
    expect(broadcastRecipientSendStepId('bcast:1', 'row/2')).toBe(
      'send-bcast_1-row_2'
    );
  });
});

describe('broadcastDelivery function config', () => {
  it('keeps singleton/concurrency as courtesy locks, not the correctness mechanism', () => {
    const created = broadcastDelivery as unknown as {
      config: {
        id: string;
        concurrency?: { key: string; limit: number };
        singleton?: { key: string; mode: string };
      };
    };
    expect(created.config.id).toBe('broadcast-delivery');
    expect(created.config.singleton).toEqual({
      key: 'event.data.broadcastId',
      mode: 'skip',
    });
    expect(created.config.concurrency).toEqual({
      key: 'event.data.broadcastId',
      limit: 1,
    });
  });
});

describe('broadcastChunkDelivery function config', () => {
  it('registers the chunk worker on broadcast/chunk.deliver', () => {
    const created = broadcastChunkDelivery as unknown as {
      config: {
        id: string;
        concurrency?: { key: string; limit: number };
        onFailure?: unknown;
      };
    };
    expect(created.config.id).toBe('broadcast-chunk-delivery');
    expect(created.config.concurrency).toEqual({
      key: 'event.data.broadcastId',
      limit: 5,
    });
    expect(typeof created.config.onFailure).toBe('function');
  });
});

describe('runBroadcastDelivery fan-out', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.broadcastFindUnique.mockResolvedValue({
      id: 'broadcast_1',
      status: 'SENDING',
      channel: 'EMAIL',
      subject: 'Event update',
      body: 'Hello',
      smsBody: null,
      audienceLabel: 'All classes (950)',
      eventId: 'event_1',
      event: { id: 'event_1', name: 'Example Conf', slug: 'example-conf' },
    });
    mocks.broadcastUpdateMany.mockResolvedValue({ count: 1 });
    mocks.broadcastRecipientCount.mockResolvedValue(0);
    mocks.broadcastRecipientUpdateMany.mockResolvedValue({ count: 1 });
    mocks.broadcastRecipientFindFirst.mockResolvedValue(null);
    mocks.registrationFindMany.mockResolvedValue([]);
    mocks.volunteerSignupFindMany.mockResolvedValue([]);
    mocks.eventSponsorFindMany.mockResolvedValue([]);
    mocks.eventIntegrationFindUnique.mockResolvedValue(null);
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.sendSms.mockResolvedValue({ success: true });
    mocks.notifySlackAnnouncement.mockResolvedValue({ success: true });
    mocks.notifyDiscordAnnouncement.mockResolvedValue({ success: true });
  });

  it('fans a 950-recipient broadcast into multiple chunk events instead of 1,000 in-run steps', async () => {
    const recipientCount = 950;
    const ids = Array.from(
      { length: recipientCount },
      (_, index) => `br_${String(index).padStart(4, '0')}`
    );
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { status?: string }; select?: { id?: boolean } }) => {
        if (args.where?.status === 'PENDING' && args.select?.id) {
          return ids.map((id) => ({ id }));
        }
        return [];
      }
    );

    const { step, invocations, sentEvents } = createMemoizingStep();
    const result = await runBroadcastDelivery(step, 'broadcast_1');

    const expectedChunks = chunkBroadcastRecipientIds(ids);
    expect(expectedChunks.length).toBeGreaterThan(1);
    expect(recipientCount).toBeGreaterThan(BROADCAST_DELIVERY_CHUNK_SIZE);
    // Old design: load + ceil(950/20) list steps + 950 per-recipient + rollup
    // exceeds Inngest's 1,000-step ceiling. New design: 2 run steps + 1 sendEvent.
    expect(invocations).toEqual(['load-broadcast', 'list-pending-ids', 'fan-out-chunks']);
    expect(invocations.some((id) => id.startsWith('deliver-recipient-'))).toBe(
      false
    );
    expect(sentEvents).toHaveLength(1);
    const payload = sentEvents[0]?.payload as {
      name: string;
      data: { recipientIds: string[]; chunkIndex: number };
    }[];
    expect(payload).toHaveLength(expectedChunks.length);
    expect(payload.every((event) => event.name === BROADCAST_CHUNK_DELIVER)).toBe(
      true
    );
    expect(payload.reduce((sum, event) => sum + event.data.recipientIds.length, 0)).toBe(
      recipientCount
    );
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(result).toEqual({
      broadcastId: 'broadcast_1',
      chunks: expectedChunks.length,
      processed: recipientCount,
      fanOut: true,
    });
  });
});

describe('runBroadcastChunkDelivery per-recipient step memoization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.broadcastFindUnique.mockResolvedValue({
      id: 'broadcast_1',
      status: 'SENDING',
      channel: 'EMAIL',
      subject: 'Event update',
      body: 'Hello',
      smsBody: null,
      audienceLabel: 'All classes (2)',
      eventId: 'event_1',
      event: { id: 'event_1', name: 'Example Conf', slug: 'example-conf' },
    });
    mocks.broadcastUpdateMany.mockResolvedValue({ count: 1 });
    mocks.broadcastRecipientCount.mockResolvedValue(0);
    mocks.broadcastRecipientFindFirst.mockResolvedValue({ id: 'owned' });
    mocks.registrationFindMany.mockResolvedValue([
      {
        id: 'registration_r',
        ticketType: { roleKind: 'ATTENDEE', isVendor: false },
      },
      {
        id: 'registration_s',
        ticketType: { roleKind: 'ATTENDEE', isVendor: false },
      },
    ]);
    mocks.volunteerSignupFindMany.mockResolvedValue([]);
    mocks.eventSponsorFindMany.mockResolvedValue([]);
    mocks.eventIntegrationFindUnique.mockResolvedValue(null);
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.sendSms.mockResolvedValue({ success: true });
    mocks.notifySlackAnnouncement.mockResolvedValue({ success: true });
    mocks.notifyDiscordAnnouncement.mockResolvedValue({ success: true });
  });

  it('does not re-send R after its send step returned, even if the row still looks PENDING', async () => {
    // R's provider send succeeds and its send step returns; a sibling crash
    // prevents THIS test run from observing markRecipient for S. A second
    // invocation simulates an Inngest retry. The memoizing StepRunner stands
    // in for Inngest's journal: a step that returned successfully is not
    // re-executed.
    let sMarkShouldFail = true;
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: {
        where?: { status?: string; id?: { in?: string[] } };
      }) => {
        if (args.where?.id?.in) {
          return [rowR, rowS].filter((row) =>
            args.where?.id?.in?.includes(row.id)
          );
        }
        if (args.where?.status === 'PENDING') {
          return sMarkShouldFail ? [rowR, rowS] : [];
        }
        return [
          { channel: 'EMAIL', status: 'SENT' },
          { channel: 'EMAIL', status: 'SENT' },
        ];
      }
    );
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: { email?: string; registrationId?: string | null };
      }) => {
        const isS =
          args.where?.registrationId === 'registration_s' ||
          args.where?.email === 's@example.com';
        if (isS && sMarkShouldFail) {
          throw new Error('simulated crash before markRecipient commits');
        }
        return { count: 1 };
      }
    );

    const { step, invocations } = createMemoizingStep();
    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id, rowS.id],
    };

    await expect(runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID)).rejects.toThrow(
      'simulated crash before markRecipient commits'
    );

    const sentAfterFirst = mocks.sendEmail.mock.calls.map(
      (call: unknown[]) => (call[0] as { to: string }).to
    );
    expect(sentAfterFirst.sort()).toEqual(['r@example.com', 's@example.com']);
    expect(invocations.slice(0, 2)).toEqual([
      'load-broadcast',
      'load-chunk-rows',
    ]);
    expect(invocations).toContain(
      broadcastRecipientClaimStepId('broadcast_1', 'br_r')
    );
    expect(invocations).toContain(
      broadcastRecipientSendStepId('broadcast_1', 'br_r')
    );
    expect(invocations).toContain(
      broadcastRecipientClaimStepId('broadcast_1', 'br_s')
    );
    expect(invocations).toContain(
      broadcastRecipientSendStepId('broadcast_1', 'br_s')
    );
    expect(invocations.some((id) => id.startsWith('deliver-recipient-'))).toBe(
      false
    );

    sMarkShouldFail = false;
    const result = await runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID);

    const sentAfterRetry = mocks.sendEmail.mock.calls.map(
      (call: unknown[]) => (call[0] as { to: string }).to
    );
    // R's send step already returned — not re-sent. S's send step threw, so
    // S is re-sent on retry (the residual at-least-once window for THAT row).
    expect(sentAfterRetry.filter((to) => to === 'r@example.com')).toHaveLength(1);
    expect(sentAfterRetry.filter((to) => to === 's@example.com')).toHaveLength(2);
    expect(result).toEqual(
      expect.objectContaining({
        broadcastId: 'broadcast_1',
        emailSent: 2,
        status: 'SENT',
        finalized: true,
      })
    );
  });

  it('claim-then-crash-before-provider: retry sends once and the row ends SENT', async () => {
    const statusById = new Map<string, string>([[rowR.id, 'PENDING']]);
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          return [rowR].filter((row) => args.where?.id?.in?.includes(row.id));
        }
        return [{ channel: 'EMAIL', status: statusById.get(rowR.id) }];
      }
    );
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: {
          id?: string;
          status?: string;
          registrationId?: string | null;
        };
        data?: { status?: string };
      }) => {
        if (args.where?.status === 'PENDING' && args.where.id) {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          return { count: 1 };
        }
        if (args.data?.status && args.where?.registrationId === 'registration_r') {
          statusById.set(rowR.id, args.data.status);
          return { count: 1 };
        }
        return { count: 1 };
      }
    );

    const memo = new Map<string, unknown>();
    const invocations: string[] = [];
    let crashBeforeProvider = true;
    const step: BroadcastDeliveryStepRunner = {
      async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
        if (memo.has(id)) {
          return memo.get(id) as T;
        }
        invocations.push(id);
        if (id.startsWith('send-') && crashBeforeProvider) {
          crashBeforeProvider = false;
          throw new Error('simulated crash before provider call');
        }
        const result = await fn();
        memo.set(id, result);
        return result;
      },
      async sendEvent() {
        return { ids: [] };
      },
    };

    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id],
    };

    await expect(runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID)).rejects.toThrow(
      'simulated crash before provider call'
    );
    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(
      invocations.filter(
        (id) => id === broadcastRecipientClaimStepId('broadcast_1', rowR.id)
      )
    ).toHaveLength(1);
    expect(
      invocations.filter(
        (id) => id === broadcastRecipientSendStepId('broadcast_1', rowR.id)
      )
    ).toHaveLength(1);

    const result = await runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID);

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'r@example.com' })
    );
    expect(statusById.get(rowR.id)).toBe('SENT');
    expect(
      invocations.filter(
        (id) => id === broadcastRecipientClaimStepId('broadcast_1', rowR.id)
      )
    ).toHaveLength(1);
    expect(
      invocations.filter(
        (id) => id === broadcastRecipientSendStepId('broadcast_1', rowR.id)
      )
    ).toHaveLength(2);
    expect(result).toEqual(
      expect.objectContaining({
        broadcastId: 'broadcast_1',
        finalized: true,
        status: 'SENT',
      })
    );
  });

  it('uncheckpointed claim success is recognized on retry of the same run id', async () => {
    const statusById = new Map<string, string>([[rowR.id, 'PENDING']]);
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          return [rowR].filter((row) => args.where?.id?.in?.includes(row.id));
        }
        return [{ channel: 'EMAIL', status: statusById.get(rowR.id) }];
      }
    );
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: {
          id?: string;
          status?: string;
          registrationId?: string | null;
        };
        data?: { status?: string; claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && args.where.id) {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        if (args.data?.status && args.where?.registrationId === 'registration_r') {
          statusById.set(rowR.id, args.data.status);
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

    const memo = new Map<string, unknown>();
    const invocations: string[] = [];
    let crashAfterClaim = true;
    const step: BroadcastDeliveryStepRunner = {
      async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
        // Claim step is never journaled: Inngest retries the same step after
        // the first success was committed to Postgres but not checkpointed.
        if (id.startsWith('claim-')) {
          invocations.push(id);
          return fn();
        }
        if (memo.has(id)) {
          return memo.get(id) as T;
        }
        invocations.push(id);
        if (id.startsWith('send-') && crashAfterClaim) {
          crashAfterClaim = false;
          throw new Error('simulated crash after uncheckpointed claim');
        }
        const result = await fn();
        memo.set(id, result);
        return result;
      },
      async sendEvent() {
        return { ids: [] };
      },
    };

    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id],
    };
    const claimStepId = broadcastRecipientClaimStepId('broadcast_1', rowR.id);

    await expect(runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID)).rejects.toThrow(
      'simulated crash after uncheckpointed claim'
    );
    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(claimedByStepId.get(rowR.id)).toBe(
      broadcastRecipientOwnershipToken(CHUNK_RUN_ID, claimStepId)
    );
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(invocations.filter((id) => id === claimStepId)).toHaveLength(1);

    const result = await runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID);

    expect(invocations.filter((id) => id === claimStepId)).toHaveLength(2);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'r@example.com' })
    );
    expect(statusById.get(rowR.id)).toBe('SENT');
    expect(result).toEqual(
      expect.objectContaining({
        broadcastId: 'broadcast_1',
        finalized: true,
        status: 'SENT',
      })
    );
  });

  it('an operator rerun with a different runId cannot send a row already claimed', async () => {
    const statusById = new Map<string, string>([[rowR.id, 'PENDING']]);
    const claimedByStepId = new Map<string, string>();
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          return [rowR].filter((row) => args.where?.id?.in?.includes(row.id));
        }
        return [{ channel: 'EMAIL', status: statusById.get(rowR.id) }];
      }
    );
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: {
          id?: string;
          status?: string;
          registrationId?: string | null;
        };
        data?: { status?: string; claimedByStepId?: string };
      }) => {
        if (args.where?.status === 'PENDING' && args.where.id) {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          if (args.data?.claimedByStepId) {
            claimedByStepId.set(args.where.id, args.data.claimedByStepId);
          }
          return { count: 1 };
        }
        if (args.data?.status && args.where?.registrationId === 'registration_r') {
          statusById.set(rowR.id, args.data.status);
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
    mocks.broadcastRecipientCount.mockImplementation(async () => {
      const status = statusById.get(rowR.id);
      return status === 'PENDING' || status === BROADCAST_RECIPIENT_CLAIM_STATUS
        ? 1
        : 0;
    });

    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id],
    };
    const claimStepId = broadcastRecipientClaimStepId('broadcast_1', rowR.id);
    const originalRunId = 'run-original';
    const rerunRunId = 'run-operator-rerun';

    const originalMemo = new Map<string, unknown>();
    let crashAfterClaim = true;
    const originalStep: BroadcastDeliveryStepRunner = {
      async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
        if (id.startsWith('claim-')) {
          return fn();
        }
        if (originalMemo.has(id)) {
          return originalMemo.get(id) as T;
        }
        if (id.startsWith('send-') && crashAfterClaim) {
          crashAfterClaim = false;
          throw new Error('simulated crash after uncheckpointed claim');
        }
        const result = await fn();
        originalMemo.set(id, result);
        return result;
      },
      async sendEvent() {
        return { ids: [] };
      },
    };

    await expect(
      runBroadcastChunkDelivery(originalStep, chunkData, originalRunId)
    ).rejects.toThrow('simulated crash after uncheckpointed claim');
    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(claimedByStepId.get(rowR.id)).toBe(
      broadcastRecipientOwnershipToken(originalRunId, claimStepId)
    );
    expect(mocks.sendEmail).not.toHaveBeenCalled();

    const { step: rerunStep } = createMemoizingStep();
    const rerunResult = await runBroadcastChunkDelivery(
      rerunStep,
      chunkData,
      rerunRunId
    );

    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(claimedByStepId.get(rowR.id)).toBe(
      broadcastRecipientOwnershipToken(originalRunId, claimStepId)
    );
    expect(rerunResult).toEqual(
      expect.objectContaining({
        broadcastId: 'broadcast_1',
        finalized: false,
        remaining: 1,
      })
    );

    const originalRetry = await runBroadcastChunkDelivery(
      originalStep,
      chunkData,
      originalRunId
    );

    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(statusById.get(rowR.id)).toBe('SENT');
    expect(originalRetry).toEqual(
      expect.objectContaining({
        broadcastId: 'broadcast_1',
        finalized: true,
        status: 'SENT',
      })
    );
  });

  it('exhausted send retries mark the claimed row FAILED, not SCHEDULED', async () => {
    const statusById = new Map<string, string>([[rowR.id, 'PENDING']]);
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          return [rowR].filter((row) => args.where?.id?.in?.includes(row.id));
        }
        return [{ channel: 'EMAIL', status: statusById.get(rowR.id) }];
      }
    );
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: {
          id?: string | { in?: string[] };
          status?: string;
          registrationId?: string | null;
        };
        data?: { status?: string; error?: string | null };
      }) => {
        if (args.where?.status === 'PENDING' && typeof args.where.id === 'string') {
          if (statusById.get(args.where.id) !== 'PENDING') return { count: 0 };
          statusById.set(args.where.id, BROADCAST_RECIPIENT_CLAIM_STATUS);
          return { count: 1 };
        }
        if (
          args.where?.status === BROADCAST_RECIPIENT_CLAIM_STATUS &&
          args.data?.status
        ) {
          const ids =
            typeof args.where.id === 'string'
              ? [args.where.id]
              : (args.where.id?.in ?? []);
          let count = 0;
          for (const id of ids) {
            if (statusById.get(id) === BROADCAST_RECIPIENT_CLAIM_STATUS) {
              statusById.set(id, args.data.status);
              count++;
            }
          }
          return { count };
        }
        if (args.data?.status && args.where?.registrationId === 'registration_r') {
          statusById.set(rowR.id, args.data.status);
          return { count: 1 };
        }
        return { count: 1 };
      }
    );
    mocks.sendEmail.mockRejectedValue(new Error('provider down'));

    const { step } = createMemoizingStep();
    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id],
    };

    await expect(runBroadcastChunkDelivery(step, chunkData, CHUNK_RUN_ID)).rejects.toThrow(
      'provider down'
    );
    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(mocks.sendEmail).toHaveBeenCalled();

    const { step: failStep } = createMemoizingStep();
    await runBroadcastChunkDeliveryOnFailure(
      failStep,
      chunkData,
      new Error('provider down'),
      CHUNK_RUN_ID
    );

    expect(statusById.get(rowR.id)).toBe('FAILED');
    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        broadcastId: 'broadcast_1',
        id: { in: [rowR.id] },
        status: BROADCAST_RECIPIENT_CLAIM_STATUS,
        claimedByStepId: {
          startsWith: broadcastRecipientOwnershipTokenPrefix(CHUNK_RUN_ID),
        },
      },
      data: {
        status: 'FAILED',
        error: 'provider down',
      },
    });
  });

  it('rerun-from-step with memoized claim=true does not send an already-SENT row', async () => {
    const claimStepId = broadcastRecipientClaimStepId('broadcast_1', rowR.id);
    const originalToken = broadcastRecipientOwnershipToken(
      'run-original',
      claimStepId
    );
    const statusById = new Map<string, string>([[rowR.id, 'SENT']]);
    const claimedByStepId = new Map<string, string>([
      [rowR.id, originalToken],
    ]);
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          return [rowR].filter((row) => args.where?.id?.in?.includes(row.id));
        }
        return [{ channel: 'EMAIL', status: statusById.get(rowR.id) }];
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
    mocks.broadcastRecipientCount.mockImplementation(async () => {
      const status = statusById.get(rowR.id);
      return status === 'PENDING' || status === BROADCAST_RECIPIENT_CLAIM_STATUS
        ? 1
        : 0;
    });

    const sendStepId = broadcastRecipientSendStepId('broadcast_1', rowR.id);
    const memo = new Map<string, unknown>([[claimStepId, true]]);
    const invocations: string[] = [];
    const step: BroadcastDeliveryStepRunner = {
      async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
        if (memo.has(id)) {
          return memo.get(id) as T;
        }
        invocations.push(id);
        const result = await fn();
        memo.set(id, result);
        return result;
      },
      async sendEvent() {
        return { ids: [] };
      },
    };

    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id],
    };

    const result = await runBroadcastChunkDelivery(
      step,
      chunkData,
      'run-rerun-from-step'
    );

    expect(invocations).not.toContain(claimStepId);
    expect(invocations).toContain(sendStepId);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(statusById.get(rowR.id)).toBe('SENT');
    expect(result).toEqual(
      expect.objectContaining({
        broadcastId: 'broadcast_1',
        finalized: true,
        status: 'SENT',
      })
    );
  });

  it("onFailure does not FAIL another run's uncheckpointed claim on the same chunk", async () => {
    const claimStepId = broadcastRecipientClaimStepId('broadcast_1', rowR.id);
    const runA = 'run-a';
    const runB = 'run-b';
    const statusById = new Map<string, string>([
      [rowR.id, BROADCAST_RECIPIENT_CLAIM_STATUS],
    ]);
    const claimedByStepId = new Map<string, string>([
      [rowR.id, broadcastRecipientOwnershipToken(runA, claimStepId)],
    ]);
    mocks.broadcastRecipientFindMany.mockImplementation(
      async (args: { where?: { id?: { in?: string[] } } }) => {
        if (args.where?.id?.in) {
          return [rowR].filter((row) => args.where?.id?.in?.includes(row.id));
        }
        return [{ channel: 'EMAIL', status: statusById.get(rowR.id) }];
      }
    );
    mocks.broadcastRecipientUpdateMany.mockImplementation(
      async (args: {
        where?: {
          id?: string | { in?: string[] };
          status?: string;
          claimedByStepId?: { startsWith?: string };
        };
        data?: { status?: string };
      }) => {
        if (
          args.where?.status === BROADCAST_RECIPIENT_CLAIM_STATUS &&
          args.data?.status
        ) {
          const ids =
            typeof args.where.id === 'string'
              ? [args.where.id]
              : (args.where.id?.in ?? []);
          const prefix = args.where.claimedByStepId?.startsWith;
          let count = 0;
          for (const id of ids) {
            if (statusById.get(id) !== BROADCAST_RECIPIENT_CLAIM_STATUS) {
              continue;
            }
            const token = claimedByStepId.get(id) ?? '';
            if (prefix && !token.startsWith(prefix)) continue;
            statusById.set(id, args.data.status);
            count++;
          }
          return { count };
        }
        return { count: 0 };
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
    mocks.broadcastRecipientCount.mockImplementation(async () => {
      const status = statusById.get(rowR.id);
      return status === 'PENDING' || status === BROADCAST_RECIPIENT_CLAIM_STATUS
        ? 1
        : 0;
    });

    const chunkData = {
      broadcastId: 'broadcast_1',
      eventId: 'event_1',
      chunkIndex: 0,
      recipientIds: [rowR.id],
    };
    const { step: failStep } = createMemoizingStep();
    await runBroadcastChunkDeliveryOnFailure(
      failStep,
      chunkData,
      new Error('run B exhausted on a different recipient'),
      runB
    );

    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
    expect(claimedByStepId.get(rowR.id)).toBe(
      broadcastRecipientOwnershipToken(runA, claimStepId)
    );
    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        broadcastId: 'broadcast_1',
        id: { in: [rowR.id] },
        status: BROADCAST_RECIPIENT_CLAIM_STATUS,
        claimedByStepId: {
          startsWith: broadcastRecipientOwnershipTokenPrefix(runB),
        },
      },
      data: expect.objectContaining({ status: 'FAILED' }),
    });

    await expect(
      claimBroadcastRecipient(rowR.id, claimStepId, runA)
    ).resolves.toBe(true);
    expect(statusById.get(rowR.id)).toBe(BROADCAST_RECIPIENT_CLAIM_STATUS);
  });
});

describe('originalFailedRunIdFromFailureEvent', () => {
  it('reads FailureEventPayload.data.run_id from the installed Inngest types', () => {
    expect(
      originalFailedRunIdFromFailureEvent({
        data: { run_id: '01HFAILEDORIGINAL', function_id: 'fn', event: {} },
      })
    ).toBe('01HFAILEDORIGINAL');
    expect(originalFailedRunIdFromFailureEvent({ data: { run_id: '' } })).toBe(
      ''
    );
    expect(originalFailedRunIdFromFailureEvent({})).toBe('');
  });

  it('onFailure passes event.data.run_id into claim-scoped cleanup', async () => {
    vi.clearAllMocks();
    mocks.broadcastFindUnique.mockResolvedValue({
      id: 'broadcast_1',
      status: 'SENDING',
      channel: 'EMAIL',
      subject: 'Event update',
      body: 'Hello',
      smsBody: null,
      audienceLabel: 'All',
      eventId: 'event_1',
      event: { id: 'event_1', name: 'Example Conf', slug: 'example-conf' },
    });
    mocks.broadcastUpdateMany.mockResolvedValue({ count: 1 });
    mocks.broadcastRecipientCount.mockResolvedValue(0);
    mocks.broadcastRecipientFindMany.mockResolvedValue([]);
    mocks.broadcastRecipientUpdateMany.mockResolvedValue({ count: 0 });

    const created = broadcastChunkDelivery as unknown as {
      config: {
        onFailure: (args: {
          event: unknown;
          error: Error;
          step: BroadcastDeliveryStepRunner;
        }) => Promise<unknown>;
      };
    };
    const { step } = createMemoizingStep();
    await created.config.onFailure({
      event: {
        data: {
          function_id: 'broadcast-chunk-delivery',
          run_id: 'run-original-failed',
          error: { name: 'Error', message: 'exhausted' },
          event: {
            data: {
              broadcastId: 'broadcast_1',
              eventId: 'event_1',
              chunkIndex: 0,
              recipientIds: [rowR.id],
            },
          },
        },
      },
      error: new Error('exhausted'),
      step,
    });

    expect(mocks.broadcastRecipientUpdateMany).toHaveBeenCalledWith({
      where: {
        broadcastId: 'broadcast_1',
        id: { in: [rowR.id] },
        status: BROADCAST_RECIPIENT_CLAIM_STATUS,
        claimedByStepId: {
          startsWith: broadcastRecipientOwnershipTokenPrefix(
            'run-original-failed'
          ),
        },
      },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });
});
