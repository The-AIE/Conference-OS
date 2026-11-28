/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Inbound support/case.inbound runs use event.data.workflowIdempotencyKey, built as caseId:messageId,
 * with three retries and claim-keyed side effects. SLA scans run every 15 minutes and claim the
 * support.sla_breach.alerted DomainEvent per case plus support-sla-breach:{caseId} delivery keys;
 * alerts are best-effort and do not mutate cases. Daily 14:00 UTC idle scans use support.idle_nudge.sent
 * and support.idle_autoclose DomainEvents, with support-idle-nudge:{caseId} and its :close key;
 * auto-close intentionally changes case status. Keep no-reply, bounce, and Auto-Submitted loop
 * prevention in src/lib/support/rules.ts under its RFC 3834 rules.
 */

import { inngest } from '@/inngest/client';
import {
  SUPPORT_CASE_INBOUND,
  SUPPORT_CASE_INBOUND_FN_ID,
  SUPPORT_IDLE_CRON_ID,
  SUPPORT_SLA_CRON_ID,
  type SupportCaseInboundEventData,
} from '@/lib/support/events';
import {
  processSupportCaseInbound,
  runIdleCaseScan,
  runSlaBreachScan,
} from '@/lib/support/workflows';

/**
 * Trigger: `support/case.inbound` (emitted by inbound pipeline after persist).
 * Idempotency: Inngest key = caseId + messageId (one run per stored message).
 * Failure mode: retries 3×; keyword updates and auto-ack use DB uniqueness.
 */
export const supportCaseInboundWorkflows = inngest.createFunction(
  {
    id: SUPPORT_CASE_INBOUND_FN_ID,
    triggers: { event: SUPPORT_CASE_INBOUND },
    idempotency: 'event.data.workflowIdempotencyKey',
    retries: 3,
  },
  async ({ event, step }) => {
    const data = event.data as SupportCaseInboundEventData;
    return step.run('process-support-inbound-workflows', async () =>
      processSupportCaseInbound(data)
    );
  }
);

/**
 * Trigger: cron every 15 minutes.
 * Idempotency: DomainEvent `support.sla_breach.alerted` per caseId +
 * Slack/Discord delivery key `support-sla-breach:{caseId}`.
 * Failure mode: alerts only; does not change case status. Partial channel
 * failure still records the domain claim so re-runs do not re-alert.
 */
export const supportSlaBreachCron = inngest.createFunction(
  {
    id: SUPPORT_SLA_CRON_ID,
    triggers: { cron: '*/15 * * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () =>
      new Date().toISOString()
    );
    const result = await step.run('scan-sla-breaches', async () =>
      runSlaBreachScan(new Date(nowIso))
    );
    return { at: nowIso, ...result };
  }
);

/**
 * Trigger: cron daily at 14:00 UTC.
 * Idempotency: DomainEvent `support.idle_nudge.sent` / `support.idle_autoclose`
 * per case; channel key `support-idle-nudge:{caseId}`.
 * Failure mode: auto-close mutates PENDING → CLOSED when idleAutoCloseDays
 * elapsed; nudge is notification-only.
 */
export const supportIdleCaseCron = inngest.createFunction(
  {
    id: SUPPORT_IDLE_CRON_ID,
    triggers: { cron: '0 14 * * *' },
    retries: 2,
  },
  async ({ step }) => {
    const nowIso = await step.run('stamp-now', async () =>
      new Date().toISOString()
    );
    const result = await step.run('scan-idle-cases', async () =>
      runIdleCaseScan(new Date(nowIso))
    );
    return { at: nowIso, ...result };
  }
);
