/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Resend } from 'resend';
import { safeEmailFromName } from '@/lib/broadcasts';
import { ERROR_CODES } from '@/lib/errors';
import { createLogger } from '@/lib/logger';
import {
  recordCapturedMail,
  resolveMailDeliveryPolicy,
} from '@/lib/mail-capture';
import { waitForResendSendSlot } from '@/lib/resend-rate-limit';

const log = createLogger('resend');

/** Side-effect-free default-sender readiness probe for bootstrap and public status. */
export function isResendConfigured(env: {
  [key: string]: string | undefined;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  MAIL_CAPTURE_MODE?: string;
  MAIL_CAPTURE_TO?: string;
  VERCEL_ENV?: string;
  NEXT_PUBLIC_APP_ENV?: string;
  NODE_ENV?: string;
} = process.env): boolean {
  // Readiness must match the same policy sendEmail applies. Capture can
  // accept a send without a provider key. Fail-closed environments are not
  // ready even when a key and sender are present.
  const policy = resolveMailDeliveryPolicy(env);
  if (policy.action === 'capture') return true;
  if (policy.action === 'fail_closed') return false;
  return Boolean(env.RESEND_API_KEY?.trim()) && isUsableSender(env.RESEND_FROM_EMAIL ?? "");
}

/** Default From, resolved at call time so tests and serverless env mutation apply. */
export function resolveDefaultFrom(): string {
  return (
    process.env.RESEND_FROM_EMAIL?.trim() ||
    'Conference OS <noreply@example.invalid>'
  );
}

/**
 * One mailbox, no header-breaking characters. Deliberately strict: an unquoted
 * RFC 5322 dot-atom local part (allowlisted `atext`, no empty or doubled
 * dots) of at most 64 octets (RFC 5321 §4.5.3.1.1), ASCII hostname labels
 * (use punycode for IDN), and a dotted domain.
 */
const MAX_LOCAL_PART_LENGTH = 64;
const LOCAL_PART_PATTERN =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_PATTERN =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z][A-Za-z0-9-]*[A-Za-z0-9]$/;

function cleanAddress(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320) return undefined;
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return undefined;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return local.length <= MAX_LOCAL_PART_LENGTH &&
    LOCAL_PART_PATTERN.test(local) &&
    DOMAIN_PATTERN.test(domain)
    ? trimmed
    : undefined;
}

/** Split `Name <addr>` or a bare address into its parts. */
function parseFrom(value: string): { name?: string; address?: string } {
  const trimmed = value.trim();
  const angled = /^([^<>]*)<([^<>]*)>\s*$/.exec(trimmed);
  if (!angled) return { address: cleanAddress(trimmed) };
  const name = safeEmailFromName(angled[1] ?? '');
  return { name: name || undefined, address: cleanAddress(angled[2]) };
}

/** Syntax and reserved-domain check; operators must verify ownership with Resend. */
export function isUsableSender(value: string): boolean {
  const address = parseFrom(value).address;
  return Boolean(address && !/[\r\n]/.test(value) &&
    !/(?:\.(invalid|test|example|localhost)|(?:@|\.)example\.(com|net|org))$/i.test(address));
}

/** Lowercase validated sender domain for customer-facing Message-ID headers. */
export function senderDomain(value: string): string | null {
  return isUsableSender(value) ? parseFrom(value).address!.split('@').pop()!.toLowerCase() : null;
}

/**
 * From header for organizer broadcasts and their test sends.
 *
 * Address: the event's Resend integration `fromEmail`, else the address in the
 * deployment default (`RESEND_FROM_EMAIL`, else the code default).
 * Display name: the integration `fromName`, else the event name, else the
 * deployment default's own name.
 *
 * An unusable integration address falls through to the deployment default, and
 * an unusable deployment default is returned unchanged so the provider reports
 * the misconfiguration instead of this function inventing a sender.
 */
export function resolveBroadcastFrom(
  eventName: string | null | undefined,
  resendConfig?: Record<string, string> | null
): string {
  const fallback = resolveDefaultFrom();
  const parsedFallback = parseFrom(fallback);

  const address = cleanAddress(resendConfig?.fromEmail) ?? parsedFallback.address;
  if (!address) return fallback;

  const name =
    safeEmailFromName(resendConfig?.fromName ?? '') ||
    safeEmailFromName(eventName ?? '') ||
    parsedFallback.name;

  return name ? `"${name}" <${address}>` : address;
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
  tags,
  beforeProviderSend,
}: {
  to: string | string[];
  subject: string;
  html: string;
  text?: string;
  from?: string;
  /** Add the configured role-based Reply-To address when present. */
  replyTo?: string | string[];
  /** Add optional Cc recipients for support reply-all messages. */
  cc?: string | string[];
  /** Pass custom RFC 5322 threading headers through to Resend unchanged. */
  headers?: Record<string, string>;
  idempotencyKey?: string;
  /** Provider tags echoed on webhook events. Invalid tags are omitted. */
  tags?: { name: string; value: string }[];
  /** Runs after the send-slot wait and before the provider request. False skips the send. */
  beforeProviderSend?: () => Promise<boolean>;
}) {
  const policy = resolveMailDeliveryPolicy();
  if (policy.action === 'fail_closed') {
    log.warn('Refusing outbound email because non-production capture is not configured');
    return {
      success: false as const,
      skipped: true as const,
      captured: false as const,
      error: ERROR_CODES.ERR_EMAIL_001.message,
      code: 'ERR_EMAIL_001' as const,
    };
  }

  if (policy.action === 'capture') {
    if (beforeProviderSend) {
      let open = false;
      try {
        open = await beforeProviderSend();
      } catch {
        return {
          success: false as const,
          skipped: true as const,
          error: ERROR_CODES.ERR_EMAIL_001.message,
          code: 'ERR_EMAIL_001' as const,
        };
      }
      if (!open) {
        return {
          success: false as const,
          skipped: true as const,
          closed: true as const,
          error: ERROR_CODES.ERR_EMAIL_001.message,
          code: 'ERR_EMAIL_001' as const,
        };
      }
    }
    const captured = recordCapturedMail({
      mode: 'capture',
      to,
      cc,
      deliveredTo: [],
      subject,
      html,
      text,
      from: from ?? resolveDefaultFrom(),
      replyTo,
      idempotencyKey,
    });
    return { success: true as const, captured: true as const, data: { id: captured.id } };
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  const sender = from ?? resolveDefaultFrom();
  if (!apiKey || !isUsableSender(sender)) {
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
  const cleanTags = tags?.filter(
    (tag) =>
      /^[A-Za-z0-9_-]{1,256}$/.test(tag.name) &&
      /^[A-Za-z0-9_-]{1,256}$/.test(tag.value),
  );

  try {
    // Pace configured sends through the shared team-wide limiter after the missing-key no-op.
    await waitForResendSendSlot();
    if (beforeProviderSend) {
      let open = false;
      try {
        open = await beforeProviderSend();
      } catch {
        // The provider was not called. A failed recheck must stay retryable.
        return {
          success: false as const,
          skipped: true as const,
          error: ERROR_CODES.ERR_EMAIL_001.message,
          code: 'ERR_EMAIL_001' as const,
        };
      }
      if (!open) {
        return {
          success: false as const,
          skipped: true as const,
          closed: true as const,
          error: ERROR_CODES.ERR_EMAIL_001.message,
          code: 'ERR_EMAIL_001' as const,
        };
      }
    }
    const redirectTo = policy.action === 'redirect' ? policy.redirectTo : null;
    const result = await new Resend(apiKey).emails.send(
      {
        from: sender,
        to: redirectTo ?? to,
        subject,
        html,
        ...(text ? { text } : {}),
        ...(!redirectTo && normalizedCc && normalizedCc.length > 0 ? { cc: normalizedCc } : {}),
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
        ...(cleanTags && cleanTags.length > 0 ? { tags: cleanTags } : {}),
      },
      { idempotencyKey }
    );
    if (result.error) {
      // The SDK also returns error objects for transport failures (no status).
      // Timeouts, idempotency conflicts, and server errors do not prove refusal.
      const status = result.error.statusCode;
      const outcome = !result.data && typeof status === 'number' && status >= 400 &&
        status < 500 && status !== 408 && status !== 409 ? 'refused' : 'unknown';
      log.error(outcome === 'refused' ? 'Resend rejected email delivery' : 'Email delivery outcome unknown', undefined, {
        code: 'ERR_EMAIL_002',
      });
      return {
        success: false as const,
        error: ERROR_CODES.ERR_EMAIL_002.message,
        code: 'ERR_EMAIL_002' as const,
        outcome,
      };
    }
    if (!result.data?.id) {
      return { success: false as const, error: ERROR_CODES.ERR_EMAIL_002.message,
        code: 'ERR_EMAIL_002' as const, outcome: 'unknown' as const };
    }
    if (redirectTo) {
      recordCapturedMail({
        mode: 'redirect',
        to,
        cc: normalizedCc,
        deliveredTo: [redirectTo],
        subject,
        html,
        text,
        from: sender,
        replyTo: normalizedReplyTo,
        idempotencyKey,
      });
    }
    return { success: true as const, data: result.data };
  } catch {
    log.error('Failed to send email', undefined, { code: 'ERR_EMAIL_002' });
    return {
      success: false as const,
      error: ERROR_CODES.ERR_EMAIL_002.message,
      code: 'ERR_EMAIL_002' as const,
      outcome: 'unknown' as const,
    };
  }
}
