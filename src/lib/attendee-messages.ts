/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #443: peer messaging via platform relay (AttendeeMessage).
 *
 * Sender never sees recipient email/phone. Delivery uses CommPreference
 * `community` category. Contact is gated by DirectoryProfile.contactPolicy
 * (missing profile = NOBODY). Safety (#454): block, rate limit, and
 * organizer-disabled messaging are enforced server-side on send.
 */

import { createLogger } from "@/lib/logger";
import { ATTENDEE_MESSAGE_MAX_BODY } from './attendee-messages-constants';
import {
  canSend,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { InputSecurityError, sanitizeFreeText } from '@/lib/input-security';
import {
  assertMessagingAllowed,
  assertUnderDailyRateLimit,
  MessageSafetyError,
  type MessageSafetyDb,
} from '@/lib/message-safety';
import { assertClean, ModerationError } from '@/lib/moderation';
import { sendPushToEmail, type PushSubscriptionDb } from '@/lib/push-subscriptions';
import { publicAppUrl } from '@/lib/public-app-url';
import { isResendConfigured, sendEmail } from '@/lib/resend';
import { isTwilioConfigured, sendSms } from '@/lib/twilio';

const log = createLogger("lib-attendee-messages");

export { ATTENDEE_MESSAGE_MAX_BODY } from './attendee-messages-constants';
const ATTENDEE_MESSAGE_PREVIEW_CHARS = 180;
const PEER_MESSAGE_COMM_CATEGORY = 'community' as const;

export type ContactPolicyValue = 'EVERYONE' | 'MUTUAL_ONLY' | 'NOBODY';
export type AttendeeMessageStatusValue =
  | 'PENDING'
  | 'DELIVERED'
  | 'FAILED'
  | 'BLOCKED';

/** Public-safe peer identity — never includes email/phone. */
export type PeerPublicIdentity = {
  registrationId: string;
  firstName: string;
  lastName: string;
  organization: string | null;
  jobTitle: string | null;
  avatarUrl: string | null;
};

export type PublicAttendeeMessage = {
  id: string;
  eventId: string;
  fromRegistrationId: string;
  toRegistrationId: string;
  body: string;
  status: AttendeeMessageStatusValue;
  inReplyToId: string | null;
  createdAt: Date;
  deliveredAt: Date | null;
  direction: 'sent' | 'received';
  peer: PeerPublicIdentity;
};

export type ThreadSummary = {
  peer: PeerPublicIdentity;
  lastMessage: {
    id: string;
    bodyPreview: string;
    createdAt: Date;
    direction: 'sent' | 'received';
    status: AttendeeMessageStatusValue;
  };
  messageCount: number;
};

export type SendPeerMessageInput = {
  eventId: string;
  eventSlug: string;
  eventName: string;
  fromRegistrationId: string;
  toRegistrationId: string;
  body: string;
  inReplyToId?: string | null;
};

export type SendPeerMessageResult =
  | {
      ok: true;
      message: {
        id: string;
        status: AttendeeMessageStatusValue;
        createdAt: Date;
      };
    }
  | { ok: false; error: string; code?: string };

/** Injectable Prisma surface for unit tests. */
export type AttendeeMessageDb = {
  registration: {
    findUnique: (args: {
      where: { id: string };
      select?: Record<string, unknown>;
    }) => Promise<RegistrationRow | null>;
    findFirst?: (args: {
      where: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) => Promise<RegistrationRow | null>;
  };
  directoryProfile: {
    findUnique: (args: {
      where: { registrationId: string };
      select?: { contactPolicy?: boolean };
    }) => Promise<{ contactPolicy: ContactPolicyValue } | null>;
  };
  /** Optional #444 mutual-connection surface; missing = treat as no mutual. */
  directoryConnection?: {
    findUnique: (args: {
      where: {
        eventId_fromRegistrationId_toRegistrationId: {
          eventId: string;
          fromRegistrationId: string;
          toRegistrationId: string;
        };
      };
    }) => Promise<{ id: string } | null>;
  };
  attendeeMessage: {
    create: (args: {
      data: {
        eventId: string;
        fromRegistrationId: string;
        toRegistrationId: string;
        body: string;
        status: AttendeeMessageStatusValue;
        inReplyToId?: string | null;
      };
    }) => Promise<{
      id: string;
      status: AttendeeMessageStatusValue;
      createdAt: Date;
      body: string;
      fromRegistrationId: string;
      toRegistrationId: string;
      eventId: string;
    }>;
    update: (args: {
      where: { id: string };
      data: {
        status?: AttendeeMessageStatusValue;
        deliveredAt?: Date | null;
        failureReason?: string | null;
      };
    }) => Promise<unknown>;
    findFirst: (args: {
      where: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) => Promise<{ id: string } | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, string> | Array<Record<string, string>>;
      take?: number;
      select?: Record<string, unknown>;
      include?: Record<string, unknown>;
    }) => Promise<MessageRow[]>;
    count?: (args: { where: Record<string, unknown> }) => Promise<number>;
  };
  /** Optional safety surface (#454). When present, send enforces block + rate limit. */
  event?: MessageSafetyDb['event'];
  messageBlock?: MessageSafetyDb['messageBlock'];
  messageReport?: MessageSafetyDb['messageReport'];
  auditLog?: MessageSafetyDb['auditLog'];
};

type RegistrationRow = {
  id: string;
  eventId: string;
  clerkUserId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  organization?: string | null;
  jobTitle?: string | null;
  avatarUrl?: string | null;
  status: string;
  smsConsent?: boolean | null;
  peerMessagingDisabled?: boolean | null;
};

type MessageRow = {
  id: string;
  eventId: string;
  fromRegistrationId: string;
  toRegistrationId: string;
  body: string;
  status: AttendeeMessageStatusValue;
  inReplyToId?: string | null;
  createdAt: Date;
  deliveredAt?: Date | null;
  fromRegistration?: {
    id: string;
    firstName: string;
    lastName: string;
    organization?: string | null;
    jobTitle?: string | null;
    avatarUrl?: string | null;
  };
  toRegistration?: {
    id: string;
    firstName: string;
    lastName: string;
    organization?: string | null;
    jobTitle?: string | null;
    avatarUrl?: string | null;
  };
};

export class PeerMessageError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'PeerMessageError';
    this.code = code;
  }
}

export function normalizeMessageBody(raw: string): string {
  if (typeof raw !== 'string') {
    throw new InputSecurityError('Message body is required.', 'invalid-type');
  }
  const cleaned = sanitizeFreeText(raw).trim();
  if (!cleaned) {
    throw new InputSecurityError('Message body is required.', 'empty');
  }
  if (cleaned.length > ATTENDEE_MESSAGE_MAX_BODY) {
    throw new InputSecurityError(
      `Message must be ${ATTENDEE_MESSAGE_MAX_BODY} characters or fewer.`,
      'too-long'
    );
  }
  assertClean(cleaned, { label: 'message', allowEmpty: false });
  return cleaned;
}

export function messagePreview(
  body: string,
  max = ATTENDEE_MESSAGE_PREVIEW_CHARS
): string {
  const text = body.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function toPeerPublicIdentity(
  reg: {
    id: string;
    firstName: string;
    lastName: string;
    organization?: string | null;
    jobTitle?: string | null;
    avatarUrl?: string | null;
  }
): PeerPublicIdentity {
  return {
    registrationId: reg.id,
    firstName: reg.firstName,
    lastName: reg.lastName,
    organization: reg.organization ?? null,
    jobTitle: reg.jobTitle ?? null,
    avatarUrl: reg.avatarUrl ?? null,
  };
}

/**
 * Pure contact-policy evaluation (inject prior mutual signal).
 * Missing profile → NOBODY (privacy default).
 */
export function evaluateContactPolicy(args: {
  policy: ContactPolicyValue | null | undefined;
  hasPriorExchange: boolean;
  /** #444: mutual DirectoryConnection (A→B and B→A) also unlocks MUTUAL_ONLY. */
  areMutual?: boolean;
}): { allowed: boolean; reason?: string } {
  const policy = args.policy ?? 'NOBODY';
  if (policy === 'NOBODY') {
    return {
      allowed: false,
      reason:
        'This attendee is not accepting messages. They must open their contact policy first.',
    };
  }
  if (policy === 'EVERYONE') {
    return { allowed: true };
  }
  // MUTUAL_ONLY: prior message exchange OR mutual directory connection (#444).
  if (args.hasPriorExchange || args.areMutual === true) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason:
      'This attendee only accepts messages from mutual connections. Connect via their QR or directory first.',
  };
}

function buildReplyPath(
  eventSlug: string,
  peerRegistrationId: string
): string {
  return `/events/${eventSlug}/me/messages/${encodeURIComponent(peerRegistrationId)}`;
}

function buildReplyAbsoluteUrl(
  eventSlug: string,
  peerRegistrationId: string
): string {
  return publicAppUrl(buildReplyPath(eventSlug, peerRegistrationId));
}

export function buildPeerNotificationContent(args: {
  eventName: string;
  senderFirstName: string;
  senderLastName: string;
  body: string;
  replyUrl: string;
}): { subject: string; text: string; html: string; sms: string } {
  const senderName =
    `${args.senderFirstName} ${args.senderLastName}`.trim() || 'An attendee';
  const preview = messagePreview(args.body);
  const subject = `Message from ${senderName} · ${args.eventName}`;
  const text = [
    `${senderName} sent you a message at ${args.eventName}:`,
    '',
    preview,
    '',
    `Reply in the app (addresses stay private): ${args.replyUrl}`,
    '',
    'You are receiving this because you registered for this event. Manage community notifications in your communication preferences.',
  ].join('\n');

  const html = `
<div style="font-family: system-ui, -apple-system, sans-serif; line-height: 1.5; color: #111;">
  <p><strong>${escapeHtml(senderName)}</strong> sent you a message at <strong>${escapeHtml(args.eventName)}</strong>:</p>
  <blockquote style="margin: 1rem 0; padding: 0.75rem 1rem; border-left: 3px solid #307fe2; background: #f8fafc;">
    ${escapeHtml(preview)}
  </blockquote>
  <p>
    <a href="${escapeHtml(args.replyUrl)}" style="display: inline-block; background: #307fe2; color: #fff; text-decoration: none; padding: 0.6rem 1rem; border-radius: 0.5rem; font-weight: 600;">
      Reply in ConferenceOS
    </a>
  </p>
  <p style="font-size: 0.875rem; color: #4b5563;">
    Your email and phone stay private — messages relay through the platform.
  </p>
</div>`.trim();

  const sms = `${senderName} @ ${args.eventName}: ${messagePreview(args.body, 100)} Reply: ${args.replyUrl}`;

  return { subject, text, html, sms };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Whether recipient contactPolicy allows this sender.
 * Uses DirectoryProfile (missing = NOBODY) and prior message exchange for MUTUAL_ONLY.
 */
async function assertCanMessagePeer(
  db: AttendeeMessageDb,
  args: {
    eventId: string;
    fromRegistrationId: string;
    toRegistrationId: string;
  }
): Promise<void> {
  if (args.fromRegistrationId === args.toRegistrationId) {
    throw new PeerMessageError(
      'You cannot message yourself.',
      'self_message'
    );
  }

  const [fromReg, toReg] = await Promise.all([
    db.registration.findUnique({
      where: { id: args.fromRegistrationId },
      select: {
        id: true,
        eventId: true,
        status: true,
        firstName: true,
        lastName: true,
        email: true,
        clerkUserId: true,
        peerMessagingDisabled: true,
      },
    }),
    db.registration.findUnique({
      where: { id: args.toRegistrationId },
      select: {
        id: true,
        eventId: true,
        status: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        clerkUserId: true,
        smsConsent: true,
      },
    }),
  ]);

  if (!fromReg || fromReg.eventId !== args.eventId) {
    throw new PeerMessageError(
      'Your registration was not found for this event.',
      'sender_not_found'
    );
  }
  if (!toReg || toReg.eventId !== args.eventId) {
    throw new PeerMessageError(
      'That attendee is not registered for this event.',
      'recipient_not_found'
    );
  }
  if (fromReg.status !== 'CONFIRMED') {
    throw new PeerMessageError(
      'Only confirmed attendees can send messages.',
      'sender_not_confirmed'
    );
  }
  if (toReg.status !== 'CONFIRMED') {
    throw new PeerMessageError(
      'You can only message confirmed attendees.',
      'recipient_not_confirmed'
    );
  }

  // #454: block list + organizer-disabled messaging (server-side only).
  if (db.messageBlock && db.event) {
    try {
      await assertMessagingAllowed(db as unknown as MessageSafetyDb, {
        eventId: args.eventId,
        fromRegistrationId: args.fromRegistrationId,
        toRegistrationId: args.toRegistrationId,
      });
    } catch (err) {
      if (err instanceof MessageSafetyError) {
        throw new PeerMessageError(err.message, err.code);
      }
      throw err;
    }
  } else if (fromReg.peerMessagingDisabled === true) {
    throw new PeerMessageError(
      'Messaging has been disabled for your registration at this event. Contact the organizers if you believe this is a mistake.',
      'sender_disabled'
    );
  }

  const profile = await db.directoryProfile.findUnique({
    where: { registrationId: args.toRegistrationId },
    select: { contactPolicy: true },
  });

  const prior = await db.attendeeMessage.findFirst({
    where: {
      eventId: args.eventId,
      OR: [
        {
          fromRegistrationId: args.fromRegistrationId,
          toRegistrationId: args.toRegistrationId,
        },
        {
          fromRegistrationId: args.toRegistrationId,
          toRegistrationId: args.fromRegistrationId,
        },
      ],
      status: { in: ['PENDING', 'DELIVERED'] },
    },
    select: { id: true },
  });

  let areMutual = false;
  if (db.directoryConnection) {
    const [aToB, bToA] = await Promise.all([
      db.directoryConnection.findUnique({
        where: {
          eventId_fromRegistrationId_toRegistrationId: {
            eventId: args.eventId,
            fromRegistrationId: args.fromRegistrationId,
            toRegistrationId: args.toRegistrationId,
          },
        },
      }),
      db.directoryConnection.findUnique({
        where: {
          eventId_fromRegistrationId_toRegistrationId: {
            eventId: args.eventId,
            fromRegistrationId: args.toRegistrationId,
            toRegistrationId: args.fromRegistrationId,
          },
        },
      }),
    ]);
    areMutual = Boolean(aToB && bToA);
  }

  const decision = evaluateContactPolicy({
    policy: profile?.contactPolicy,
    hasPriorExchange: Boolean(prior),
    areMutual,
  });

  if (!decision.allowed) {
    throw new PeerMessageError(
      decision.reason ?? 'This attendee cannot be messaged.',
      'contact_policy'
    );
  }
}

/**
 * Create message + relay notification (email/SMS via community prefs).
 * Never returns recipient contact details to the caller.
 */
export async function sendPeerMessage(
  db: AttendeeMessageDb,
  prefDb: CommPreferenceDb,
  input: SendPeerMessageInput,
  pushDb: PushSubscriptionDb
): Promise<SendPeerMessageResult> {
  let body: string;
  try {
    body = normalizeMessageBody(input.body);
  } catch (err) {
    if (err instanceof InputSecurityError || err instanceof ModerationError) {
      return { ok: false, error: err.message, code: 'invalid_body' };
    }
    throw err;
  }

  try {
    await assertCanMessagePeer(db, {
      eventId: input.eventId,
      fromRegistrationId: input.fromRegistrationId,
      toRegistrationId: input.toRegistrationId,
    });
  } catch (err) {
    if (err instanceof PeerMessageError) {
      return { ok: false, error: err.message, code: err.code };
    }
    throw err;
  }

  // #454: per-sender daily rate limit (server-side; not bypassable by client).
  if (db.event && typeof db.attendeeMessage.count === 'function') {
    try {
      await assertUnderDailyRateLimit(db as unknown as MessageSafetyDb, {
        eventId: input.eventId,
        fromRegistrationId: input.fromRegistrationId,
      });
    } catch (err) {
      if (err instanceof MessageSafetyError) {
        return { ok: false, error: err.message, code: err.code };
      }
      throw err;
    }
  }

  if (input.inReplyToId) {
    const parent = await db.attendeeMessage.findFirst({
      where: {
        id: input.inReplyToId,
        eventId: input.eventId,
        OR: [
          {
            fromRegistrationId: input.fromRegistrationId,
            toRegistrationId: input.toRegistrationId,
          },
          {
            fromRegistrationId: input.toRegistrationId,
            toRegistrationId: input.fromRegistrationId,
          },
        ],
      },
      select: { id: true },
    });
    if (!parent) {
      return {
        ok: false,
        error: 'The message you are replying to was not found in this thread.',
        code: 'reply_not_found',
      };
    }
  }

  const [fromReg, toReg] = await Promise.all([
    db.registration.findUnique({
      where: { id: input.fromRegistrationId },
      select: {
        id: true,
        eventId: true,
        status: true,
        firstName: true,
        lastName: true,
        email: true,
        clerkUserId: true,
      },
    }),
    db.registration.findUnique({
      where: { id: input.toRegistrationId },
      select: {
        id: true,
        eventId: true,
        status: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        clerkUserId: true,
        smsConsent: true,
      },
    }),
  ]);

  if (!fromReg || !toReg) {
    return {
      ok: false,
      error: 'Registration not found.',
      code: 'not_found',
    };
  }

  const created = await db.attendeeMessage.create({
    data: {
      eventId: input.eventId,
      fromRegistrationId: input.fromRegistrationId,
      toRegistrationId: input.toRegistrationId,
      body,
      status: 'PENDING',
      inReplyToId: input.inReplyToId ?? null,
    },
  });

  const replyUrl = buildReplyAbsoluteUrl(
    input.eventSlug,
    input.fromRegistrationId
  );
  const content = buildPeerNotificationContent({
    eventName: input.eventName,
    senderFirstName: fromReg.firstName,
    senderLastName: fromReg.lastName,
    body,
    replyUrl,
  });

  const delivery = await deliverPeerNotification({
    prefDb,
    pushDb,
    toEmail: toReg.email,
    toPhone: toReg.phone ?? null,
    smsConsent: toReg.smsConsent ?? null,
    replyUrl,
    // Direction-independent so both sides of a thread collapse to one tag.
    threadKey: [input.fromRegistrationId, input.toRegistrationId].sort().join('-'),
    content,
  });

  if (delivery.anySuccess) {
    // Push alone can satisfy `anySuccess` (#74 B33), so a DELIVERED row may
    // still hide a failed email or SMS leg. Keep those errors on the row
    // instead of clearing them — the status says a channel got through, the
    // reason says which ones did not.
    const partialFailure = delivery.errors.join('; ');
    await db.attendeeMessage.update({
      where: { id: created.id },
      data: {
        status: 'DELIVERED',
        deliveredAt: new Date(),
        failureReason: partialFailure ? partialFailure.slice(0, 500) : null,
      },
    });
    return {
      ok: true,
      message: {
        id: created.id,
        status: 'DELIVERED',
        createdAt: created.createdAt,
      },
    };
  }

  const reason =
    delivery.errors.join('; ') ||
    'No notification channel accepted the message.';
  log.warn('[attendee-messages] delivery failed for message', { arg0: created.id, reason: reason });

  await db.attendeeMessage.update({
    where: { id: created.id },
    data: {
      status: 'FAILED',
      failureReason: reason.slice(0, 500),
    },
  });

  // Message is still stored so the inbox shows it; status reflects notify fail.
  return {
    ok: true,
    message: {
      id: created.id,
      status: 'FAILED',
      createdAt: created.createdAt,
    },
  };
}

export type DeliveryAttemptResult = {
  anySuccess: boolean;
  email?: { attempted: boolean; success: boolean; skipped?: boolean; error?: string };
  sms?: { attempted: boolean; success: boolean; skipped?: boolean; error?: string };
  push?: { attempted: boolean; success: boolean; skipped?: boolean; error?: string };
  errors: string[];
};

/**
 * Relay notify on community channel prefs. Graceful when Resend/Twilio/push
 * unconfigured. Push (#74 B33) is a bonus channel alongside email/SMS — it
 * never replaces them, and `sendPushToEmail` enforces the CommPreference
 * push × community opt-out itself.
 */
export async function deliverPeerNotification(args: {
  prefDb: CommPreferenceDb;
  pushDb: PushSubscriptionDb;
  toEmail: string;
  toPhone: string | null;
  smsConsent: boolean | null;
  replyUrl: string;
  /** Stable per-thread key so this + later messages replace one push notification, not stack. */
  threadKey: string;
  content: { subject: string; text: string; html: string; sms: string };
}): Promise<DeliveryAttemptResult> {
  const errors: string[] = [];
  let anySuccess = false;

  const emailAllowed = await canSend(
    args.toEmail,
    'email',
    PEER_MESSAGE_COMM_CATEGORY,
    args.prefDb
  );

  let emailResult: DeliveryAttemptResult['email'];
  if (!emailAllowed) {
    emailResult = {
      attempted: false,
      success: false,
      skipped: true,
      error: 'Recipient opted out of community email',
    };
  } else if (!isResendConfigured()) {
    log.warn('[attendee-messages] Resend unconfigured; skipping email relay');
    emailResult = {
      attempted: false,
      success: false,
      skipped: true,
      error: 'Resend not configured',
    };
    errors.push('Resend not configured');
  } else {
    const sent = await sendEmail({
      to: args.toEmail,
      subject: args.content.subject,
      html: args.content.html,
      text: args.content.text,
    });
    emailResult = {
      attempted: true,
      success: Boolean(sent.success),
      skipped: Boolean(sent.skipped),
      error: sent.success ? undefined : sent.error,
    };
    if (sent.success) {
      anySuccess = true;
    } else if (sent.error) {
      errors.push(sent.error);
    }
  }

  let smsResult: DeliveryAttemptResult['sms'];
  const phone = args.toPhone?.trim() || null;
  const smsConsented = args.smsConsent === true;

  if (!phone || !smsConsented) {
    smsResult = {
      attempted: false,
      success: false,
      skipped: true,
      error: !phone ? 'No phone on file' : 'SMS consent not granted',
    };
  } else {
    const smsAllowed = await canSend(
      args.toEmail,
      'sms',
      PEER_MESSAGE_COMM_CATEGORY,
      args.prefDb
    );
    if (!smsAllowed) {
      smsResult = {
        attempted: false,
        success: false,
        skipped: true,
        error: 'Recipient opted out of community SMS',
      };
    } else if (!isTwilioConfigured()) {
      log.warn('[attendee-messages] Twilio unconfigured; skipping SMS relay');
      smsResult = {
        attempted: false,
        success: false,
        skipped: true,
        error: 'Twilio not configured',
      };
    } else {
      const sent = await sendSms({ to: phone, body: args.content.sms });
      smsResult = {
        attempted: true,
        success: Boolean(sent.success),
        skipped: Boolean(sent.skipped),
        error: sent.success ? undefined : sent.error,
      };
      if (sent.success) {
        anySuccess = true;
      } else if (sent.error && !sent.skipped) {
        errors.push(sent.error);
      }
    }
  }

  let pushResult: DeliveryAttemptResult['push'];
  try {
    // Deliberately generic: unlike email/SMS (already gated behind the
    // recipient's own inbox/phone), a push notification renders on a lock
    // screen anyone nearby can see. Never put the sender's name or any
    // message content in the payload — only that a message is waiting.
    const pushSent = await sendPushToEmail(
      args.toEmail,
      {
        title: 'New message on ConferenceOS',
        body: 'Open the app to read and reply.',
        url: args.replyUrl,
        tag: `peer-message-${args.threadKey}`,
      },
      {
        pushDb: args.pushDb,
        prefDb: args.prefDb,
        category: PEER_MESSAGE_COMM_CATEGORY,
      }
    );
    pushResult = pushSent.skippedPreference
      ? {
          attempted: false,
          success: false,
          skipped: true,
          error: 'Recipient opted out of community push',
        }
      : {
          attempted: pushSent.attempted > 0,
          success: pushSent.sent > 0,
          skipped: pushSent.attempted === 0,
          error:
            pushSent.attempted > 0 && pushSent.sent === 0
              ? 'No push subscription accepted the notification'
              : undefined,
        };
    if (pushSent.sent > 0) {
      anySuccess = true;
    }
  } catch (error) {
    // Push is a bonus channel — a DB/lookup failure here must never make
    // an otherwise-successful email/SMS relay look failed.
    const message = error instanceof Error ? error.message : 'Push send failed';
    log.warn('[attendee-messages] push relay threw', { message: message });
    pushResult = { attempted: false, success: false, skipped: true, error: message };
  }

  return { anySuccess, email: emailResult, sms: smsResult, push: pushResult, errors };
}

/**
 * Inbox thread list for a registration (sent + received), no PII of peers.
 */
export async function listThreadSummaries(
  db: AttendeeMessageDb,
  args: { eventId: string; registrationId: string; take?: number }
): Promise<ThreadSummary[]> {
  const take = Math.min(Math.max(args.take ?? 50, 1), 200);
  const rows = await db.attendeeMessage.findMany({
    where: {
      eventId: args.eventId,
      OR: [
        { fromRegistrationId: args.registrationId },
        { toRegistrationId: args.registrationId },
      ],
      status: { not: 'BLOCKED' },
    },
    orderBy: { createdAt: 'desc' },
    take: take * 4,
    include: {
      fromRegistration: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          avatarUrl: true,
        },
      },
      toRegistration: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          avatarUrl: true,
        },
      },
    },
  });

  const byPeer = new Map<string, ThreadSummary>();

  for (const row of rows) {
    const isSent = row.fromRegistrationId === args.registrationId;
    const peerReg = isSent ? row.toRegistration : row.fromRegistration;
    if (!peerReg) continue;
    const peerId = peerReg.id;
    const existing = byPeer.get(peerId);
    if (existing) {
      existing.messageCount += 1;
      continue;
    }
    byPeer.set(peerId, {
      peer: toPeerPublicIdentity(peerReg),
      lastMessage: {
        id: row.id,
        bodyPreview: messagePreview(row.body),
        createdAt: row.createdAt,
        direction: isSent ? 'sent' : 'received',
        status: row.status,
      },
      messageCount: 1,
    });
    if (byPeer.size >= take) break;
  }

  return [...byPeer.values()];
}

/**
 * Full thread between two registrations for the same event (public fields only).
 */
export async function listThreadMessages(
  db: AttendeeMessageDb,
  args: {
    eventId: string;
    myRegistrationId: string;
    peerRegistrationId: string;
    take?: number;
  }
): Promise<PublicAttendeeMessage[]> {
  const take = Math.min(Math.max(args.take ?? 100, 1), 300);
  const rows = await db.attendeeMessage.findMany({
    where: {
      eventId: args.eventId,
      status: { not: 'BLOCKED' },
      OR: [
        {
          fromRegistrationId: args.myRegistrationId,
          toRegistrationId: args.peerRegistrationId,
        },
        {
          fromRegistrationId: args.peerRegistrationId,
          toRegistrationId: args.myRegistrationId,
        },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take,
    include: {
      fromRegistration: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          avatarUrl: true,
        },
      },
      toRegistration: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
          jobTitle: true,
          avatarUrl: true,
        },
      },
    },
  });

  return rows.map((row) => {
    const isSent = row.fromRegistrationId === args.myRegistrationId;
    const peerReg = isSent ? row.toRegistration : row.fromRegistration;
    return {
      id: row.id,
      eventId: row.eventId,
      fromRegistrationId: row.fromRegistrationId,
      toRegistrationId: row.toRegistrationId,
      body: row.body,
      status: row.status,
      inReplyToId: row.inReplyToId ?? null,
      createdAt: row.createdAt,
      deliveredAt: row.deliveredAt ?? null,
      direction: isSent ? 'sent' : 'received',
      peer: toPeerPublicIdentity(
        peerReg ?? {
          id: args.peerRegistrationId,
          firstName: 'Attendee',
          lastName: '',
        }
      ),
    };
  });
}

/**
 * Strip any accidental email/phone fields from a public DTO (defense in depth).
 */
export function assertNoContactLeak(value: unknown): void {
  if (value == null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoContactLeak(item);
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const lower = key.toLowerCase();
    if (
      lower === 'email' ||
      lower === 'phone' ||
      lower === 'phonenumber' ||
      lower.endsWith('email') ||
      lower.endsWith('phone')
    ) {
      throw new PeerMessageError(
        'Internal error: contact fields must not leave the relay layer.',
        'pii_leak'
      );
    }
    if (child && typeof child === 'object') {
      assertNoContactLeak(child);
    }
  }
}
