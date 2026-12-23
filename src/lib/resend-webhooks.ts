/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Handle Resend bounces and complaints. Suppress future non-transactional mail
 * for the mailbox. Mark a SpeakerComm row BOUNCED only when the event names
 * that message. Without a message id, do not rewrite acceptance rows.
 */

import { Resend } from 'resend';
import {
  COMM_CATEGORIES,
  isValidCommEmail,
  normalizeCommEmail,
  upsertCommPreference,
  type CommCategory,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';

/** Categories flipped off on hard bounce or spam complaint (email channel). */
export const EMAIL_SUPPRESS_CATEGORIES = [
  'marketing',
  'event_updates',
  'community',
] as const satisfies readonly CommCategory[];

export type EmailDeliverabilityEvent =
  | 'email.bounced'
  | 'email.complained'
  | 'email.suppressed';

const SUPPRESS_TYPES = new Set<string>([
  'email.bounced',
  'email.complained',
  'email.suppressed',
]);

/** Statuses we may move to BOUNCED when a hard bounce arrives. */
const MARKABLE_STATUSES = [
  'PENDING',
  'SCHEDULED',
  'SENT',
  'DELIVERED',
  'OPENED',
  'CLICKED',
] as const;

export type DeliverabilityDb = CommPreferenceDb & {
  broadcastRecipient?: {
    updateMany: (args: {
      where: Record<string, unknown>;
      data: { status: 'BOUNCED'; error?: string };
    }) => Promise<{ count: number }>;
  };
  speakerComm?: {
    updateMany: (args: {
      where: Record<string, unknown>;
      data: { status: 'BOUNCED' };
    }) => Promise<{ count: number }>;
  };
};

export type DeliverabilityEventOptions = {
  errorDetail?: string;
  /** SpeakerComm id when the provider event names that message. */
  speakerCommId?: string;
};

export type ApplyDeliverabilityResult = {
  ok: boolean;
  email: string | null;
  eventType: string;
  suppressedCategories: CommCategory[];
  broadcastRecipientsUpdated: number;
  speakerCommsUpdated: number;
  error?: string;
};

/** Resend tag echoed on email webhooks. Name and value stay within Resend's tag alphabet. */
export const SPEAKER_COMM_MESSAGE_TAG = 'speaker_comm_id';
const SPEAKER_COMM_TAG_VALUE = /^[A-Za-z0-9_-]{1,256}$/;

export function speakerCommSendTag(id: string): { name: string; value: string } | null {
  if (!SPEAKER_COMM_TAG_VALUE.test(id)) return null;
  return { name: SPEAKER_COMM_MESSAGE_TAG, value: id };
}

/** SpeakerComm id from a verified Resend event, or null when the event does not name one. */
export function extractSpeakerCommId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const value = speakerCommTagValue((data as { tags?: unknown }).tags);
  if (!value || !SPEAKER_COMM_TAG_VALUE.test(value)) return null;
  return value;
}

function speakerCommTagValue(tags: unknown): string | null {
  if (!tags) return null;
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (!tag || typeof tag !== 'object') continue;
      const name = (tag as { name?: unknown }).name;
      const value = (tag as { value?: unknown }).value;
      if (name === SPEAKER_COMM_MESSAGE_TAG && typeof value === 'string') return value;
    }
    return null;
  }
  if (typeof tags !== 'object') return null;
  const value = (tags as Record<string, unknown>)[SPEAKER_COMM_MESSAGE_TAG];
  return typeof value === 'string' ? value : null;
}

export function isEmailDeliverabilityEvent(
  type: string
): type is EmailDeliverabilityEvent {
  return SUPPRESS_TYPES.has(type);
}

/**
 * Pull recipient addresses from a Resend email event payload (`data.to`).
 */
export function extractEventRecipients(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return [];
  const to = (data as { to?: unknown }).to;
  if (typeof to === 'string' && isValidCommEmail(to)) {
    return [normalizeCommEmail(to)];
  }
  if (!Array.isArray(to)) return [];
  const out: string[] = [];
  for (const entry of to) {
    if (typeof entry === 'string' && isValidCommEmail(entry)) {
      out.push(normalizeCommEmail(entry));
    }
  }
  return [...new Set(out)];
}

export function bounceErrorMessage(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return 'bounced';
  const data = (payload as { data?: { bounce?: { type?: string; message?: string } } })
    .data;
  const bounce = data?.bounce;
  if (!bounce) return 'bounced';
  const parts = [bounce.type, bounce.message].filter(
    (p): p is string => typeof p === 'string' && p.trim().length > 0
  );
  return parts.length > 0 ? parts.join(': ').slice(0, 500) : 'bounced';
}

/**
 * Suppress non-transactional email and mark recent comm rows BOUNCED.
 */
export async function applyEmailDeliverabilityEvent(
  eventType: string,
  rawEmail: string,
  db: DeliverabilityDb,
  options?: DeliverabilityEventOptions
): Promise<ApplyDeliverabilityResult> {
  if (!isEmailDeliverabilityEvent(eventType)) {
    return {
      ok: true,
      email: null,
      eventType,
      suppressedCategories: [],
      broadcastRecipientsUpdated: 0,
      speakerCommsUpdated: 0,
    };
  }

  if (!isValidCommEmail(rawEmail)) {
    return {
      ok: false,
      email: null,
      eventType,
      suppressedCategories: [],
      broadcastRecipientsUpdated: 0,
      speakerCommsUpdated: 0,
      error: 'Invalid recipient email',
    };
  }

  const email = normalizeCommEmail(rawEmail);
  const suppressedCategories: CommCategory[] = [];

  // Suppress every non-transactional email category (today: marketing,
  // event_updates, community). Transactional stays allowed for receipts.
  for (const category of COMM_CATEGORIES) {
    if (category === 'transactional') continue;
    await upsertCommPreference(
      {
        email,
        channel: 'email',
        category,
        optedIn: false,
      },
      db
    );
    suppressedCategories.push(category);
  }

  let broadcastRecipientsUpdated = 0;
  let speakerCommsUpdated = 0;
  const errorDetail = (options?.errorDetail ?? eventType).slice(0, 500);

  if (db.broadcastRecipient) {
    // Match case-insensitively: store lowercase emails when possible; also try
    // exact + common variants via equals on normalized form only (app stores
    // mixed case historically — Prisma lacks mode:insensitive on all DBs, so
    // we update by exact normalized email and by original if different).
    const result = await db.broadcastRecipient.updateMany({
      where: {
        email: { equals: email, mode: 'insensitive' },
        channel: { in: ['EMAIL', 'BOTH'] },
        status: { in: [...MARKABLE_STATUSES] },
      },
      data: {
        status: 'BOUNCED',
        error: errorDetail,
      },
    });
    broadcastRecipientsUpdated = result.count;
  }

  if (db.speakerComm) {
    const messageId = options?.speakerCommId?.trim();
    const shared = {
      recipientEmail: { equals: email, mode: 'insensitive' },
      channel: { in: ['EMAIL', 'BOTH'] },
      status: { in: [...MARKABLE_STATUSES] },
    };
    const result = await db.speakerComm.updateMany({
      where: messageId
        ? { ...shared, id: messageId }
        : {
            ...shared,
            // A mailbox-only event cannot tell which acceptance bounced.
            commType: { not: 'CFP_ACCEPTED' },
            // Recipient-only events cannot confirm an in-flight or unknown send.
            NOT: [
              { cfpSubmissionId: { not: null }, status: 'PENDING', sentAt: null },
              // An unsent reminder claim has not reached the provider yet.
              { commType: 'CONFIRM_ATTENDANCE', status: 'SCHEDULED', sentAt: null },
            ],
          },
      data: { status: 'BOUNCED' },
    });
    speakerCommsUpdated = result.count;
  }

  return {
    ok: true,
    email,
    eventType,
    suppressedCategories,
    broadcastRecipientsUpdated,
    speakerCommsUpdated,
  };
}

export function isResendWebhookConfigured(): boolean {
  return Boolean(process.env.RESEND_WEBHOOK_SECRET?.trim());
}

/**
 * Verify Svix-signed Resend webhook. Throws on invalid signature.
 * Uses the Resend SDK (no extra dependency).
 */
export function verifyResendWebhookPayload(input: {
  payload: string;
  id: string;
  timestamp: string;
  signature: string;
  webhookSecret?: string;
}): ReturnType<Resend['webhooks']['verify']> {
  const secret =
    input.webhookSecret?.trim() ||
    process.env.RESEND_WEBHOOK_SECRET?.trim() ||
    '';
  if (!secret) {
    throw new Error('RESEND_WEBHOOK_SECRET is not configured');
  }
  // API key is unused for verify(); pass a placeholder when only the webhook
  // secret is set (common in webhook-only unit tests).
  const apiKey = process.env.RESEND_API_KEY?.trim() || 're_webhook_verify_only';
  const resend = new Resend(apiKey);
  return resend.webhooks.verify({
    payload: input.payload,
    headers: {
      id: input.id,
      timestamp: input.timestamp,
      signature: input.signature,
    },
    webhookSecret: secret,
  });
}
