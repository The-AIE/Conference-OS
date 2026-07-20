/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Resend } from 'resend';

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
  from,
  idempotencyKey,
}: {
  to: string;
  subject: string;
  html: string;
  text?: string;
  from?: string;
  idempotencyKey?: string;
}) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return {
      success: false as const,
      skipped: true as const,
      error: 'Resend not configured',
    };
  }

  try {
    const result = await new Resend(apiKey).emails.send(
      {
        from: from || 'Conference OS <noreply@conferenceos.app>',
        to,
        subject,
        html,
        ...(text ? { text } : {}),
      },
      { idempotencyKey }
    );
    if (result.error) {
      console.error('Resend rejected email delivery:', result.error.name);
      return {
        success: false as const,
        error: 'Email provider rejected the message',
      };
    }
    return { success: true as const, data: result.data };
  } catch (error) {
    console.error(
      'Failed to send email:',
      error instanceof Error ? error.name : 'unknown error'
    );
    return { success: false as const, error: 'Email provider request failed' };
  }
}
