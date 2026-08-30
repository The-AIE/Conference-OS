/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1608 Finding 1 — durable organizer broadcast delivery + stuck-SENDING
 * watchdog.
 *
 * Orchestrator (`broadcast/send.requested`): load context, list PENDING
 * recipient ids, fan out one `broadcast/chunk.deliver` event per chunk via
 * a single `step.sendEvent` array. Does not send per-recipient steps, so a
 * 950-row broadcast stays well under Inngest's 1,000-step ceiling.
 *
 * Chunk worker (`broadcast/chunk.deliver`): two memoized `step.run`s per
 * recipient — claim, then send+mark. After its own rows, it counts
 * unresolved rows across the whole broadcast and finalizes if none remain.
 * Two chunks finishing together are serialized by `updateMany` where
 * Broadcast.status is still SENDING. Send-step retries are Inngest's; the
 * claim outcome is durable. The send step re-verifies live ownership
 * before the provider (memoized `claimed=true` is not enough). Exhausted
 * retries mark THIS run's remaining claimed rows FAILED via `onFailure`
 * rather than leaving them SCHEDULED or failing another run's claims.
 *
 * `singleton` / `concurrency` on these functions are belt-and-suspenders
 * (less redundant work). Correctness is the per-row claim, not these locks.
 *
 * Watchdog: flags Broadcast rows still SENDING past the threshold. It does
 * not auto-restart; making the stall visible is the entire job here.
 */

import { inngest } from '@/inngest/client';
import {
  BROADCAST_CHUNK_DELIVER,
  BROADCAST_DELIVERY_MAX_CHUNKS,
  BROADCAST_SEND_REQUESTED,
  BROADCAST_SEND_RETRIES_EXHAUSTED_REASON,
  broadcastChunkEventId,
  broadcastRecipientOwnershipToken,
  chunkBroadcastRecipientIds,
  claimBroadcastRecipient,
  failUnresolvedClaimedBroadcastRecipients,
  listBroadcastDeliveryRowsByIds,
  listPendingBroadcastRecipientIds,
  loadBroadcastDeliveryContext,
  sendAndMarkBroadcastRecipient,
  tryFinalizeBroadcastDelivery,
  type BroadcastChunkDeliverData,
  type BroadcastDeliveryContext,
  type BroadcastSendRequestedData,
  type PendingBroadcastDeliveryRow,
} from '@/lib/broadcast-delivery';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';

const log = createLogger('inngest-broadcast-delivery');

export const BROADCAST_STUCK_SENDING_RECONCILE_REQUESTED =
  'broadcast/reconcile.stuck-sending' as const;

/** A broadcast sitting SENDING longer than this is worth a human look. */
export const BROADCAST_STUCK_SENDING_THRESHOLD_MS = 30 * 60 * 1000;

export type StuckSendingBroadcast = {
  id: string;
  eventId: string;
  recipientCount: number;
  emailSent: number;
  smsSent: number;
  failedCount: number;
  createdAt: Date;
  ageMs: number;
};

/**
 * Find every Broadcast still SENDING past the threshold and log each one
 * loudly. Returns the full list so the Inngest run history has a durable
 * report — this function performs no writes and never auto-restarts.
 */
export async function findStuckSendingBroadcasts(
  now: Date = new Date()
): Promise<StuckSendingBroadcast[]> {
  const cutoff = new Date(now.getTime() - BROADCAST_STUCK_SENDING_THRESHOLD_MS);
  const rows = await prisma.broadcast.findMany({
    where: { status: 'SENDING', createdAt: { lt: cutoff } },
    select: {
      id: true,
      eventId: true,
      recipientCount: true,
      emailSent: true,
      smsSent: true,
      failedCount: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  const stuck = rows.map((row) => ({
    ...row,
    ageMs: now.getTime() - row.createdAt.getTime(),
  }));

  for (const row of stuck) {
    log.error(
      'Broadcast stuck SENDING past threshold — needs manual reconciliation',
      undefined,
      {
        code: 'ERR_JOB_LOG_BROADCAST_STUCK_SENDING',
        broadcastId: row.id,
        eventId: row.eventId,
        recipientCount: row.recipientCount,
        ageMinutes: Math.round(row.ageMs / 60_000),
      }
    );
  }

  return stuck;
}

/**
 * Minimal `step` shape this file depends on — narrow enough to fake in a
 * unit test without a real Inngest harness. Matches the session-reminders
 * pattern. `sendEvent` accepts one payload or an array (SDK batch API).
 */
export type BroadcastDeliveryStepRunner = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  sendEvent: (
    id: string,
    payload:
      | { name: string; data: unknown; id?: string }
      | { name: string; data: unknown; id?: string }[]
  ) => Promise<unknown>;
};

/** Inngest step IDs allow letters, digits, `_`, and `-`. CUIDs are already
 *  safe; this strips anything else (including `:`) so a derived id cannot
 *  fail the planner. */
function sanitizeStepIdPart(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '_');
  return (cleaned.length > 0 ? cleaned : 'id').slice(0, 80);
}

export function broadcastRecipientClaimStepId(
  broadcastId: string,
  recipientId: string
): string {
  return `claim-${sanitizeStepIdPart(broadcastId)}-${sanitizeStepIdPart(recipientId)}`;
}

export function broadcastRecipientSendStepId(
  broadcastId: string,
  recipientId: string
): string {
  return `send-${sanitizeStepIdPart(broadcastId)}-${sanitizeStepIdPart(recipientId)}`;
}

/**
 * Claim then send as two independently memoized steps. Do not wrap the send
 * step in try/catch here: a throw must surface so Inngest retries send only.
 * Exhaustion is `onFailure` → `runBroadcastChunkDeliveryOnFailure`.
 * `runId` is Inngest `BaseContext.runId` (function-run id): stable across
 * retries of this run, distinct from an operator rerun or a second chunk
 * invocation.
 */
export async function runBroadcastRecipientDelivery(
  step: Pick<BroadcastDeliveryStepRunner, 'run'>,
  context: BroadcastDeliveryContext,
  row: PendingBroadcastDeliveryRow,
  runId: string
) {
  const claimStepId = broadcastRecipientClaimStepId(context.broadcastId, row.id);
  const ownershipToken = broadcastRecipientOwnershipToken(runId, claimStepId);
  const claimed = await step.run(claimStepId, () =>
    claimBroadcastRecipient(row.id, claimStepId, runId)
  );
  if (!claimed) {
    return { id: row.id, success: false, skipped: true as const };
  }
  return step.run(
    broadcastRecipientSendStepId(context.broadcastId, row.id),
    () => sendAndMarkBroadcastRecipient(context, row, ownershipToken)
  );
}

/**
 * Orchestrator: list PENDING ids and fan out chunk events. Extracted so a
 * unit test can exercise `step.sendEvent` with a fake runner.
 */
export async function runBroadcastDelivery(
  step: BroadcastDeliveryStepRunner,
  broadcastId: string
) {
  const loaded = await step.run('load-broadcast', async () => {
    return loadBroadcastDeliveryContext(broadcastId);
  });
  if (!loaded.ok) {
    return { skipped: true as const, reason: loaded.reason };
  }

  const { context } = loaded;
  const recipientIds = await step.run('list-pending-ids', async () => {
    return listPendingBroadcastRecipientIds(broadcastId);
  });

  if (recipientIds.length === 0) {
    const finalization = await step.run('maybe-finalize', async () => {
      return tryFinalizeBroadcastDelivery(context);
    });
    return {
      broadcastId,
      chunks: 0,
      processed: 0,
      fanOut: true as const,
      ...finalization,
    };
  }

  const chunks = chunkBroadcastRecipientIds(recipientIds);
  if (chunks.length > BROADCAST_DELIVERY_MAX_CHUNKS) {
    throw new Error(
      'Broadcast delivery exceeded chunk cap with PENDING rows remaining'
    );
  }

  await step.sendEvent(
    'fan-out-chunks',
    chunks.map((chunkIds, chunkIndex) => ({
      id: broadcastChunkEventId(broadcastId, chunkIndex, chunkIds[0] ?? 'empty'),
      name: BROADCAST_CHUNK_DELIVER,
      data: {
        broadcastId,
        eventId: context.eventId,
        chunkIndex,
        recipientIds: chunkIds,
      } satisfies BroadcastChunkDeliverData,
    }))
  );

  return {
    broadcastId,
    chunks: chunks.length,
    processed: recipientIds.length,
    fanOut: true as const,
  };
}

/**
 * One chunk's per-recipient claim then send (two steps), then idempotent
 * finalize. Extracted so a unit test can exercise the real `step.run`
 * call sites. Send-step throws propagate so Inngest retries send only.
 */
export async function runBroadcastChunkDelivery(
  step: Pick<BroadcastDeliveryStepRunner, 'run'>,
  data: BroadcastChunkDeliverData,
  runId: string
) {
  const loaded = await step.run('load-broadcast', async () => {
    return loadBroadcastDeliveryContext(data.broadcastId);
  });
  if (!loaded.ok) {
    return { skipped: true as const, reason: loaded.reason };
  }

  const { context } = loaded;
  const rows = await step.run('load-chunk-rows', async () => {
    return listBroadcastDeliveryRowsByIds(context, data.recipientIds);
  });

  await Promise.all(
    rows.map((row) => runBroadcastRecipientDelivery(step, context, row, runId))
  );

  const finalization = await step.run('maybe-finalize', async () => {
    return tryFinalizeBroadcastDelivery(context);
  });

  return {
    broadcastId: data.broadcastId,
    chunkIndex: data.chunkIndex,
    processed: rows.length,
    ...finalization,
  };
}

function deliveryRetriesExhaustedReason(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.slice(0, 200);
  }
  return BROADCAST_SEND_RETRIES_EXHAUSTED_REASON;
}

/**
 * Original failed function-run id from Inngest's `onFailure` event.
 *
 * `FailureEventPayload.data.run_id` in `node_modules/inngest/types.d.ts`
 * (the `run_id` field on the internal function-failed event). This is the
 * run that exhausted retries — not the failure handler's own invocation
 * `runId`. Missing/empty → do not fail any rows (never blanket-FAIL).
 */
export function originalFailedRunIdFromFailureEvent(event: unknown): string {
  if (!event || typeof event !== 'object') return '';
  const data = 'data' in event ? event.data : undefined;
  if (!data || typeof data !== 'object') return '';
  const runId = 'run_id' in data ? data.run_id : undefined;
  return typeof runId === 'string' && runId.trim() ? runId.trim() : '';
}

/**
 * After the chunk function exhausts retries, mark still-claimed rows that
 * THIS failed run owns FAILED (not SCHEDULED) and attempt finalize. SENT
 * rows and other runs' claims are not touched.
 */
export async function runBroadcastChunkDeliveryOnFailure(
  step: Pick<BroadcastDeliveryStepRunner, 'run'>,
  data: BroadcastChunkDeliverData,
  error: unknown,
  originalFailedRunId: string
) {
  const reason = deliveryRetriesExhaustedReason(error);
  await step.run('fail-unresolved-claimed', async () => {
    return failUnresolvedClaimedBroadcastRecipients(
      data.broadcastId,
      data.recipientIds,
      originalFailedRunId,
      reason
    );
  });

  const loaded = await step.run('load-broadcast-on-failure', async () => {
    return loadBroadcastDeliveryContext(data.broadcastId);
  });
  if (!loaded.ok) {
    return { skipped: true as const, reason: loaded.reason };
  }
  return step.run('maybe-finalize-on-failure', async () => {
    return tryFinalizeBroadcastDelivery(loaded.context);
  });
}

function chunkDataFromUnknown(raw: unknown): BroadcastChunkDeliverData | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Partial<BroadcastChunkDeliverData>;
  const broadcastId =
    typeof data.broadcastId === 'string' ? data.broadcastId.trim() : '';
  if (!broadcastId) return null;
  const recipientIds = Array.isArray(data.recipientIds)
    ? data.recipientIds.filter((id): id is string => typeof id === 'string')
    : [];
  return {
    broadcastId,
    eventId: typeof data.eventId === 'string' ? data.eventId : '',
    chunkIndex:
      typeof data.chunkIndex === 'number' && Number.isFinite(data.chunkIndex)
        ? data.chunkIndex
        : 0,
    recipientIds,
  };
}

export const broadcastDelivery = inngest.createFunction(
  {
    id: 'broadcast-delivery',
    triggers: { event: BROADCAST_SEND_REQUESTED },
    retries: 4,
    // Belt-and-suspenders, not correctness-critical: skip a duplicate
    // orchestrator while one is already in-flight for this broadcastId.
    // Per-row atomic claim is what prevents double-send.
    singleton: {
      key: 'event.data.broadcastId',
      mode: 'skip',
    },
    concurrency: {
      key: 'event.data.broadcastId',
      limit: 1,
    },
  },
  async ({ event, step }) => {
    const data = (event.data ?? {}) as BroadcastSendRequestedData;
    const broadcastId = data.broadcastId?.trim();
    if (!broadcastId) {
      return { skipped: true as const, reason: 'missing_id' };
    }
    return runBroadcastDelivery(
      step as unknown as BroadcastDeliveryStepRunner,
      broadcastId
    );
  }
);

export const broadcastChunkDelivery = inngest.createFunction(
  {
    id: 'broadcast-chunk-delivery',
    triggers: { event: BROADCAST_CHUNK_DELIVER },
    retries: 4,
    // Courtesy: bound overlapping chunk runs of the same broadcast. Does
    // not make correctness; the per-row claim does.
    concurrency: {
      key: 'event.data.broadcastId',
      limit: 5,
    },
    // Catch-after-retries-exhausted: mark THIS run's claimed-but-unsent
    // rows FAILED so they are not left SCHEDULED. Scope is
    // `event.data.run_id` (original failed run), not every SCHEDULED row
    // in the chunk. Do not try/catch the send step itself — that would
    // mark FAILED on the first throw and skip retries.
    onFailure: async ({ event, error, step }) => {
      const data = chunkDataFromUnknown(
        (event as { data?: { event?: { data?: unknown } } }).data?.event
          ?.data
      );
      if (!data) {
        return { skipped: true as const, reason: 'missing_id' };
      }
      return runBroadcastChunkDeliveryOnFailure(
        step as unknown as Pick<BroadcastDeliveryStepRunner, 'run'>,
        data,
        error,
        originalFailedRunIdFromFailureEvent(event)
      );
    },
  },
  async ({ event, step, runId }) => {
    const data = chunkDataFromUnknown(event.data);
    if (!data) {
      return { skipped: true as const, reason: 'missing_id' };
    }
    return runBroadcastChunkDelivery(
      step as unknown as Pick<BroadcastDeliveryStepRunner, 'run'>,
      data,
      runId
    );
  }
);

export const broadcastStuckSendingReconcile = inngest.createFunction(
  {
    id: 'broadcast-stuck-sending-reconcile',
    triggers: { event: BROADCAST_STUCK_SENDING_RECONCILE_REQUESTED },
    retries: 2,
  },
  async ({ step }) => {
    const stuck = await step.run('find-stuck-sending-broadcasts', async () => {
      return findStuckSendingBroadcasts();
    });
    return { stuckCount: stuck.length, stuck };
  }
);

/**
 * Hourly sweep of every Broadcast stuck SENDING past the threshold.
 * Complements the event-driven reconcile for operator/manual triggers.
 */
export const broadcastStuckSendingCron = inngest.createFunction(
  {
    id: 'broadcast-stuck-sending-cron',
    triggers: { cron: '0 * * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const stuck = await step.run('find-stuck-sending-broadcasts', async () => {
      return findStuckSendingBroadcasts();
    });
    return { stuckCount: stuck.length, stuck };
  }
);
