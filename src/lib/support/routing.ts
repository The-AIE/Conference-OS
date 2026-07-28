/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure queue routing for support-desk inbound (#877).
 *
 * Pipeline (after thread-match fails to attach to an existing case):
 *  1. Evaluate QueueRoutingRule rows in ascending priority (lower wins).
 *  2. Match kinds: to_address | from_domain | from_email | subject_keyword.
 *  3. Fallback: event's default queue (General).
 */

import {
  emailDomain,
  normalizeEmail,
  normalizeAddressList,
} from '@/lib/support/parse';

export type RoutingMatchKind =
  | 'TO_ADDRESS'
  | 'FROM_DOMAIN'
  | 'FROM_EMAIL'
  | 'SUBJECT_KEYWORD';

export type RoutingRuleInput = {
  id: string;
  queueId: string;
  matchKind: RoutingMatchKind | string;
  matchValue: string;
  /** Lower number = higher priority. */
  priority: number;
  enabled?: boolean;
};

export type RoutingMailInput = {
  /** Normalized recipient addresses (to + received_for). */
  toAddresses: string[];
  fromEmail: string | null;
  subject: string | null | undefined;
};

export type RoutingDecision =
  | { kind: 'rule'; queueId: string; ruleId: string }
  | { kind: 'fallback'; queueId: string }
  | { kind: 'none' };

function includesAddress(haystack: string[], needle: string): boolean {
  const n = normalizeEmail(needle);
  if (!n) return false;
  return haystack.some((a) => a === n);
}

/**
 * Does a single rule match this mail? Pure; no I/O.
 */
export function ruleMatches(
  rule: RoutingRuleInput,
  mail: RoutingMailInput
): boolean {
  if (rule.enabled === false) return false;
  const value = (rule.matchValue ?? '').trim().toLowerCase();
  if (!value) return false;

  switch (rule.matchKind) {
    case 'TO_ADDRESS':
      return includesAddress(mail.toAddresses, value);
    case 'FROM_DOMAIN': {
      const domain = emailDomain(mail.fromEmail);
      if (!domain) return false;
      // Exact domain or trailing subdomain match (mail.foo.com matches foo.com).
      return domain === value || domain.endsWith(`.${value}`);
    }
    case 'FROM_EMAIL': {
      const from = normalizeEmail(mail.fromEmail);
      return Boolean(from && from === value);
    }
    case 'SUBJECT_KEYWORD': {
      const subject = (mail.subject ?? '').toLowerCase();
      return subject.includes(value);
    }
    default:
      return false;
  }
}

/**
 * Pick the first matching rule by ascending priority.
 * Caller supplies only enabled rules or sets enabled=false to skip.
 */
export function selectRoutingQueue(
  rules: readonly RoutingRuleInput[],
  mail: RoutingMailInput,
  fallbackQueueId: string | null | undefined
): RoutingDecision {
  const ordered = [...rules]
    .filter((r) => r.enabled !== false)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  for (const rule of ordered) {
    if (ruleMatches(rule, mail)) {
      return { kind: 'rule', queueId: rule.queueId, ruleId: rule.id };
    }
  }

  if (fallbackQueueId) {
    return { kind: 'fallback', queueId: fallbackQueueId };
  }
  return { kind: 'none' };
}

/**
 * Match inbound recipients against queue.inboundAddress rows (exact email).
 * Used to resolve event + preferred queue before rules run.
 */
export function matchQueueByInboundAddress(
  queues: readonly { id: string; eventId: string; inboundAddress: string | null }[],
  toAddresses: string[]
): { id: string; eventId: string } | null {
  const targets = new Set(normalizeAddressList(toAddresses));
  if (targets.size === 0) return null;
  for (const q of queues) {
    const addr = normalizeEmail(q.inboundAddress);
    if (addr && targets.has(addr)) {
      return { id: q.id, eventId: q.eventId };
    }
  }
  return null;
}
