/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Support desk workflows (#879) — Inngest functions.
 *
 * | Function                    | Trigger                         | Idempotency                         | Failure mode                          |
 * |-----------------------------|---------------------------------|-------------------------------------|---------------------------------------|
 * | support-case-inbound-workflows | event `support/case.inbound` | `event.data.caseId`+`messageId`    | step retries; side effects claim-keyed |
 * | support-sla-breach-cron     | cron every 15 min               | DomainEvent `support.sla_breach…` + delivery keys per case | best-effort alert; no case mutation |
 * | support-idle-case-cron      | cron daily 14:00 UTC            | DomainEvent idle nudge / autoclose  | auto-close is intentional mutation    |
 *
 * Auto-ack loop guards (no-reply / bounce / Auto-Submitted) live in
 * `src/lib/support/rules.ts` — see the RFC 3834 comment block there.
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
