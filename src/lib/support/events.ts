/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest event names + payload shapes for support desk workflows (#879).
 */

import type { AutoAckHeaderInput } from '@/lib/support/rules';

/** Fired after inbound successfully creates or appends a SupportCase message. */
export const SUPPORT_CASE_INBOUND = 'support/case.inbound' as const;

export type SupportCaseInboundEventData = {
  eventId: string;
  caseId: string;
  caseNumber: number;
  queueId: string;
  /** True when this inbound created a new SupportCase (not a reply). */
  isNewCase: boolean;
  fromEmail: string;
  fromName?: string | null;
  subject: string;
  /** Plain-text body snippet for keyword evaluation (may be truncated). */
  bodyText?: string | null;
  messageId: string;
  /** Headers used by auto-ack loop guards. */
  headers?: AutoAckHeaderInput | null;
  /** Precomputed Inngest idempotency key: caseId + messageId. */
  workflowIdempotencyKey: string;
};

export const SUPPORT_SLA_CRON_ID = 'support-sla-breach-cron';
export const SUPPORT_IDLE_CRON_ID = 'support-idle-case-cron';
export const SUPPORT_CASE_INBOUND_FN_ID = 'support-case-inbound-workflows';
