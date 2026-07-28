/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure outbound support-desk helpers (#878) — safe for unit tests (no server-only).
 */

import {
  clampInboundText,
  sanitizeInboundEmailHtml,
} from '@/lib/support/sanitize';
import {
  CASE_SUBJECT_TOKEN_RE,
  formatCaseSubjectToken,
} from '@/lib/support/thread';
import { normalizeMessageId } from '@/lib/support/parse';

const MAX_REPLY_BODY = 50_000;

/**
 * Build the outbound subject: keep existing [CASE-nnn], ensure Re: prefix.
 */
export function buildOutboundReplySubject(
  caseNumber: number,
  originalSubject: string
): string {
  const token = formatCaseSubjectToken(caseNumber);
  const cleaned = (originalSubject || '').trim() || 'Support request';
  let withToken = cleaned;
  if (!CASE_SUBJECT_TOKEN_RE.test(cleaned)) {
    withToken = `${token} ${cleaned}`;
  }
  if (/^re:\s*/i.test(withToken)) {
    return withToken;
  }
  return `Re: ${withToken}`;
}

/**
 * Format Message-ID / In-Reply-To / References values with angle brackets.
 */
export function formatAngleMessageId(id: string): string {
  const bare = normalizeMessageId(id) ?? id.trim().toLowerCase();
  if (!bare) return '';
  return `<${bare}>`;
}

/**
 * Build References header: prior message-ids (oldest→newest) + in-reply-to.
 */
export function buildReferencesHeader(
  priorMessageIds: readonly string[],
  inReplyTo: string | null
): string | null {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const raw of priorMessageIds) {
    const n = normalizeMessageId(raw);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    ordered.push(n);
  }
  if (inReplyTo) {
    const n = normalizeMessageId(inReplyTo);
    if (n && !seen.has(n)) {
      seen.add(n);
      ordered.push(n);
    }
  }
  if (ordered.length === 0) return null;
  return ordered.map((id) => `<${id}>`).join(' ');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Convert organizer reply body to sanitized HTML + plain text for send/store.
 */
export function prepareOutboundBody(body: string): {
  bodyText: string;
  bodyHtmlSanitized: string;
  html: string;
} {
  const trimmed = body.trim().slice(0, MAX_REPLY_BODY);
  const looksLikeHtml = /<\/?[a-z][\s\S]*>/i.test(trimmed);
  if (looksLikeHtml) {
    const sanitized = sanitizeInboundEmailHtml(trimmed);
    const text =
      clampInboundText(
        sanitized.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      ) ?? '';
    return {
      bodyText: text,
      bodyHtmlSanitized: sanitized,
      html: sanitized || `<p>${escapeHtml(trimmed)}</p>`,
    };
  }
  const text = clampInboundText(trimmed) ?? '';
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('');
  const html = paragraphs || `<p>${escapeHtml(text)}</p>`;
  return {
    bodyText: text,
    bodyHtmlSanitized: sanitizeInboundEmailHtml(html),
    html,
  };
}

export { MAX_REPLY_BODY };
