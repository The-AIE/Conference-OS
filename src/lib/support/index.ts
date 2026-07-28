/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Support-desk inbound library (#877).
 * Cases are SupportCase (never "ticket"). UI lives in #878.
 */

export {
  DEFAULT_SUPPORT_QUEUES,
  DEFAULT_SUPPORT_QUEUE_SLUG,
  type DefaultSupportQueueDef,
} from '@/lib/support/defaults';
export {
  decideMessageIdDedupe,
  type DedupeDecision,
} from '@/lib/support/dedupe';
export {
  normalizeEmail,
  parseFromHeader,
  normalizeMessageId,
  extractMessageIdsFromHeader,
  emailDomain,
  normalizeAddressList,
  getHeader,
} from '@/lib/support/parse';
export {
  ruleMatches,
  selectRoutingQueue,
  matchQueueByInboundAddress,
  type RoutingMatchKind,
  type RoutingRuleInput,
  type RoutingMailInput,
  type RoutingDecision,
} from '@/lib/support/routing';
export {
  sanitizeInboundEmailHtml,
  clampInboundText,
  MAX_INBOUND_HTML_LENGTH,
  MAX_INBOUND_TEXT_LENGTH,
} from '@/lib/support/sanitize';
export {
  extractCaseNumberFromSubject,
  formatCaseSubjectToken,
  collectThreadMessageIds,
  shouldReopenOnInboundReply,
  reopenStatusOnInboundReply,
  messageIdsEqual,
  CASE_SUBJECT_TOKEN_RE,
} from '@/lib/support/thread';
export {
  SUPPORT_CASE_STATUSES,
  SUPPORT_CASE_STATUS_LABELS,
  isSupportCaseStatus,
  canTransitionSupportCaseStatus,
  nextSupportCaseStatuses,
  supportCaseStatusSideEffects,
  type SupportCaseStatusValue,
} from '@/lib/support/status';
export {
  buildOutboundReplySubject,
  buildReferencesHeader,
  formatAngleMessageId,
  prepareOutboundBody,
} from '@/lib/support/outbound-core';
export { slugifySupportQueueName } from '@/lib/support/queue-slug';
