/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Thread-match helpers for support-desk inbound (#877).
 *
 * Matching order (callers compose):
 *  1. In-Reply-To / References → known SupportCaseMessage.messageId
 *  2. Subject token [CASE-nnn] → SupportCase.number within event
 *  3. Else: new case (routing rules → General fallback)
 *
 * Reopen rule: when a matched case is RESOLVED, an inbound reply reopens
 * it to OPEN (CLOSED stays closed unless product policy changes later).
 */

import {
  extractMessageIdsFromHeader,
  normalizeMessageId,
} from '@/lib/support/parse';

/** Subject token: [CASE-42] or [case-42] (case-insensitive). */
export const CASE_SUBJECT_TOKEN_RE = /\[\s*case\s*-\s*(\d+)\s*]/i;

/**
 * Extract per-event case number from a subject line, if present.
 * Returns null when no [CASE-nnn] token is found.
 */
export function extractCaseNumberFromSubject(
  subject: string | null | undefined
): number | null {
  if (subject == null || !subject.trim()) return null;
  const m = subject.match(CASE_SUBJECT_TOKEN_RE);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 1) return null;
  return n;
}

/**
 * Format the human subject token for a case number.
 */
export function formatCaseSubjectToken(number: number): string {
  return `[CASE-${number}]`;
}

/**
 * Collect candidate parent Message-IDs for thread re-attach.
 * Order: In-Reply-To first, then References (left-to-right, oldest first
 * is typical; we reverse so newest ancestors are tried first after In-Reply-To).
 */
export function collectThreadMessageIds(input: {
  inReplyTo?: string | null;
  references?: string | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of extractMessageIdsFromHeader(input.inReplyTo)) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  const refs = extractMessageIdsFromHeader(input.references);
  // Prefer most recent reference (last in chain) after In-Reply-To.
  for (let i = refs.length - 1; i >= 0; i--) {
    const id = refs[i];
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Whether an inbound reply should reopen a resolved case.
 * RESOLVED → reopen; CLOSED stays closed; other statuses unchanged.
 */
export function shouldReopenOnInboundReply(
  status: string | null | undefined
): boolean {
  return status === 'RESOLVED';
}

/** Status to apply when reopening on inbound reply. */
export function reopenStatusOnInboundReply(): 'OPEN' {
  return 'OPEN';
}

/**
 * True when two message-ids refer to the same message after normalize.
 */
export function messageIdsEqual(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const na = normalizeMessageId(a);
  const nb = normalizeMessageId(b);
  return Boolean(na && nb && na === nb);
}
