/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Non-production mail sink. Outside a production runtime, or whenever
 * MAIL_CAPTURE_MODE=capture, outbound mail must not reach a real recipient.
 * Production uses the same markers as other runtime guards: VERCEL_ENV,
 * NEXT_PUBLIC_APP_ENV, or NODE_ENV outside Vercel preview/development.
 * Capture stores the message in process memory; redirect rewrites delivery to
 * MAIL_CAPTURE_TO. If neither is configured, delivery fails closed.
 */

import { createLogger, redactEmail } from '@/lib/logger';
import { isProductionSecretsEnvironment } from '@/lib/secrets-encryption-key-guard';

const log = createLogger('mail-capture');

export const MAIL_CAPTURE_MODE_ENV = 'MAIL_CAPTURE_MODE';
export const MAIL_CAPTURE_TO_ENV = 'MAIL_CAPTURE_TO';
export const MAIL_CAPTURE_MODE_CAPTURE = 'capture';

const MAX_CAPTURED_MESSAGES = 200;
const MAILBOX_PATTERN =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9]$/;

export type MailCaptureEnv = {
  [key: string]: string | undefined;
  VERCEL_ENV?: string;
  NEXT_PUBLIC_APP_ENV?: string;
  NODE_ENV?: string;
  MAIL_CAPTURE_MODE?: string;
  MAIL_CAPTURE_TO?: string;
};

export type MailDeliveryPolicy =
  | { action: 'send' }
  | { action: 'capture' }
  | { action: 'redirect'; redirectTo: string }
  | { action: 'fail_closed' };

export type CapturedMail = {
  id: string;
  capturedAt: string;
  mode: 'capture' | 'redirect';
  to: string[];
  cc: string[];
  deliveredTo: string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  replyTo?: string | string[];
  idempotencyKey?: string;
};

const capturedMail: CapturedMail[] = [];

function envValue(value: string | undefined): string {
  return value?.trim() ?? '';
}

function envToken(value: string | undefined): string {
  return envValue(value).toLowerCase();
}

/**
 * Production delivery follows the same markers as other production runtime
 * guards, including self-hosted installs that never set VERCEL_ENV.
 */
export function isProductionMailEnvironment(env: MailCaptureEnv = process.env): boolean {
  return isProductionSecretsEnvironment(env);
}

export function isMailCaptureModeEnabled(env: MailCaptureEnv = process.env): boolean {
  return envToken(env.MAIL_CAPTURE_MODE) === MAIL_CAPTURE_MODE_CAPTURE;
}

/** Capture is required outside production, and whenever capture mode is explicit. */
export function isMailCaptureRequired(env: MailCaptureEnv = process.env): boolean {
  return !isProductionMailEnvironment(env) || isMailCaptureModeEnabled(env);
}

export function isAllowlistedCaptureMailbox(value: string | undefined): value is string {
  const mailbox = envValue(value);
  return mailbox.length > 0 && mailbox.length <= 320 && MAILBOX_PATTERN.test(mailbox);
}

export function resolveMailCaptureRedirect(env: MailCaptureEnv = process.env): string | null {
  const mailbox = envValue(env.MAIL_CAPTURE_TO);
  return isAllowlistedCaptureMailbox(mailbox) ? mailbox : null;
}

/** In-memory capture is on when MAIL_CAPTURE_MODE=capture. */
export function isMailCaptureStoreEnabled(env: MailCaptureEnv = process.env): boolean {
  return isMailCaptureRequired(env) && isMailCaptureModeEnabled(env);
}

export function resolveMailDeliveryPolicy(env: MailCaptureEnv = process.env): MailDeliveryPolicy {
  const mode = envToken(env.MAIL_CAPTURE_MODE);
  // A typo such as "caputre" must not fall through to production delivery.
  if (mode && mode !== MAIL_CAPTURE_MODE_CAPTURE) return { action: 'fail_closed' };
  if (!isMailCaptureRequired(env)) return { action: 'send' };
  if (isMailCaptureModeEnabled(env)) return { action: 'capture' };
  const redirectTo = resolveMailCaptureRedirect(env);
  if (redirectTo) return { action: 'redirect', redirectTo };
  return { action: 'fail_closed' };
}

export function normalizeMailRecipients(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => entry.trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

export function recordCapturedMail(input: {
  mode: 'capture' | 'redirect';
  to: string | string[];
  cc?: string | string[];
  deliveredTo: string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  replyTo?: string | string[];
  idempotencyKey?: string;
}): CapturedMail {
  const record: CapturedMail = {
    id: `capture_${crypto.randomUUID()}`,
    capturedAt: new Date().toISOString(),
    mode: input.mode,
    to: normalizeMailRecipients(input.to),
    cc: normalizeMailRecipients(input.cc),
    deliveredTo: [...input.deliveredTo],
    subject: input.subject,
    html: input.html,
    ...(input.text ? { text: input.text } : {}),
    ...(input.from ? { from: input.from } : {}),
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
  };
  capturedMail.push(record);
  if (capturedMail.length > MAX_CAPTURED_MESSAGES) {
    capturedMail.splice(0, capturedMail.length - MAX_CAPTURED_MESSAGES);
  }
  log.info('Captured outbound email', {
    captureId: record.id,
    mode: record.mode,
    recipientCount: record.to.length + record.cc.length,
    redirected: record.mode === 'redirect',
    to: record.to.map((entry) => redactEmail(entry)).join(','),
  });
  return record;
}

/** Tests and the preview-smoke read endpoint use this snapshot. */
export function listCapturedMail(): CapturedMail[] {
  return capturedMail.map((record) => ({
    ...record,
    to: [...record.to],
    cc: [...record.cc],
    deliveredTo: [...record.deliveredTo],
  }));
}

export function resetCapturedMailForTests(): void {
  capturedMail.length = 0;
}

export function isMailCaptureReadable(env: MailCaptureEnv = process.env): boolean {
  return isMailCaptureRequired(env);
}
