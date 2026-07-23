/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Resend } from 'resend';
import { ERROR_CODES } from '@/lib/errors';
import { createLogger } from '@/lib/logger';

const log = createLogger('resend');

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
  from,
  replyTo,
  idempotencyKey,
}: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  from?: string;
  /** Optional Reply-To (#48 audience routing). Omitted when unset. */
  replyTo?: string | string[];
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

  try {
    const result = await new Resend(apiKey).emails.send(
      {
        from: from || 'Conference OS <noreply@conferenceos.app>',
        to,
        subject,
        html,
        ...(text ? { text } : {}),
        ...(normalizedReplyTo
          ? {
              replyTo: Array.isArray(normalizedReplyTo)
                ? normalizedReplyTo.length === 1
                  ? normalizedReplyTo[0]
                  : normalizedReplyTo
                : normalizedReplyTo,
            }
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
