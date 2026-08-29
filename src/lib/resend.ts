/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Resend } from 'resend';
import { ERROR_CODES } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import { waitForResendSendSlot } from '@/lib/resend-rate-limit';

const log = createLogger('resend');

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

/** Default From, resolved at call time so tests and serverless env mutation apply. */
export function resolveDefaultFrom(): string {
  return (
    process.env.RESEND_FROM_EMAIL?.trim() ||
    'Conference OS <noreply@conferenceos.app>'
  );
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
  from,
  replyTo,
  cc,
  headers,
  idempotencyKey,
}: {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  /** Optional Reply-To (#48 audience routing). Omitted when unset. */
  replyTo?: string | string[];
  /** #892 optional Cc list for support reply-all. */
  cc?: string | string[];
  /**
   * Custom RFC 5322 headers (e.g. In-Reply-To / References / Message-ID for
   * support-desk threading #878). Passed through to Resend as-is.
   */
  headers?: Record<string, string>;
  idempotencyKey?: string;
}) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return {
      success: false as const,
      skipped: true as const,
      error: ERROR_CODES.ERR_EMAIL_001.message,
      code: 'ERR_EMAIL_001' as const,
    };
  }

  const normalizedReplyTo = Array.isArray(replyTo)
    ? replyTo.map((entry) => entry.trim()).filter(Boolean)
    : typeof replyTo === 'string' && replyTo.trim()
      ? replyTo.trim()
      : undefined;

  const normalizedCc = Array.isArray(cc)
    ? cc.map((entry) => entry.trim()).filter(Boolean)
    : typeof cc === 'string' && cc.trim()
      ? [cc.trim()]
      : undefined;

  const cleanHeaders =
    headers &&
    Object.fromEntries(
      Object.entries(headers).filter(
        ([, v]) => typeof v === 'string' && v.trim().length > 0
      )
    );

  try {
    // Shared team-wide pacer (#1607). After the !apiKey no-op so we do not
    // spend a slot on a send that will not go out.
    await waitForResendSendSlot();
    const result = await new Resend(apiKey).emails.send(
      {
        from: from || resolveDefaultFrom(),
        to,
        subject,
        html,
        ...(text ? { text } : {}),
        ...(normalizedCc && normalizedCc.length > 0 ? { cc: normalizedCc } : {}),
        ...(normalizedReplyTo
          ? {
              replyTo: Array.isArray(normalizedReplyTo)
                ? normalizedReplyTo.length === 1
                  ? normalizedReplyTo[0]
                  : normalizedReplyTo
                : normalizedReplyTo,
            }
          : {}),
        ...(cleanHeaders && Object.keys(cleanHeaders).length > 0
          ? { headers: cleanHeaders }
          : {}),
      },
      { idempotencyKey }
    );
    if (result.error) {
      log.error('Resend rejected email delivery', undefined, {
        code: 'ERR_EMAIL_002',
        providerError: result.error.name,
      });
      return {
        success: false as const,
        error: ERROR_CODES.ERR_EMAIL_002.message,
        code: 'ERR_EMAIL_002' as const,
      };
    }
    return { success: true as const, data: result.data };
  } catch (error) {
    log.error('Failed to send email', error, { code: 'ERR_EMAIL_002' });
    return {
      success: false as const,
      error: ERROR_CODES.ERR_EMAIL_002.message,
      code: 'ERR_EMAIL_002' as const,
    };
  }
}
