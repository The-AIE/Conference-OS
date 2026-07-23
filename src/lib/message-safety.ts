/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #454: peer messaging safety — block, report, rate limits, moderation actions.
 *
 * Content profanity/hate gating stays in `@/lib/moderation` (already applied
 * on send via assertClean). This module owns interpersonal safety rails:
 *   - MessageBlock: one-way suppress (blocker cannot be messaged by blocked)
 *   - per-sender daily cap on new outbound peer messages
 *   - MessageReport + organizer actions (dismiss / warn / disable / remove)
 *
 * All checks are meant to run server-side inside sendPeerMessage.
 */

import { InputSecurityError, sanitizeFreeText } from '@/lib/input-security';
import { assertCleanOptional } from '@/lib/moderation';

/** Default daily outbound peer-message cap when Event.peerMessageDailyLimit is null. */
export const DEFAULT_PEER_MESSAGE_DAILY_LIMIT = 20;

export const REPORT_REASON_MAX = 500;

export type MessageReportActionTaken =
  | 'DISMISS'
  | 'WARN'
  | 'DISABLE_SENDER'
  | 'REMOVE_MESSAGE';

export type MessageReportStatusValue = 'OPEN' | 'DISMISSED' | 'ACTIONED';

export class MessageSafetyError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'MessageSafetyError';
    this.code = code;
  }
}

/** Injectable Prisma surface for unit tests. */
export type MessageSafetyDb = {
  event: {
    findUnique: (args: {
      where: { id: string };
      select?: { peerMessageDailyLimit?: boolean };
    }) => Promise<{ peerMessageDailyLimit: number | null } | null>;
  };
  registration: {
    findUnique: (args: {
      where: { id: string };
      select?: Record<string, unknown>;
    }) => Promise<{
      id: string;
      eventId: string;
      status: string;
      peerMessagingDisabled?: boolean;
      firstName?: string;
      lastName?: string;
    } | null>;
    update: (args: {
      where: { id: string };
      data: { peerMessagingDisabled?: boolean };
    }) => Promise<unknown>;
  };
  messageBlock: {
    findUnique: (args: {
      where: {
        eventId_blockerRegistrationId_blockedRegistrationId: {
          eventId: string;
          blockerRegistrationId: string;
          blockedRegistrationId: string;
        };
      };
      select?: { id?: boolean };
    }) => Promise<{ id: string } | null>;
    findFirst?: (args: {
      where: Record<string, unknown>;
      select?: { id?: boolean };
    }) => Promise<{ id: string } | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, string>;
      select?: Record<string, unknown>;
    }) => Promise<
      Array<{
        id: string;
        blockedRegistrationId: string;
        createdAt: Date;
      }>
    >;
    create: (args: {
      data: {
        eventId: string;
        blockerRegistrationId: string;
        blockedRegistrationId: string;
      };
    }) => Promise<{
      id: string;
      eventId: string;
      blockerRegistrationId: string;
      blockedRegistrationId: string;
      createdAt: Date;
    }>;
    delete: (args: { where: { id: string } }) => Promise<unknown>;
    deleteMany?: (args: {
      where: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
  attendeeMessage: {
    count: (args: { where: Record<string, unknown> }) => Promise<number>;
    updateMany: (args: {
      where: Record<string, unknown>;
      data: { status?: string };
    }) => Promise<{ count: number }>;
    update: (args: {
      where: { id: string };
      data: { status?: string };
    }) => Promise<unknown>;
    findFirst: (args: {
      where: Record<string, unknown>;
      select?: Record<string, unknown>;
    }) => Promise<{
      id: string;
      eventId: string;
      fromRegistrationId: string;
      toRegistrationId: string;
      body?: string;
      status?: string;
    } | null>;
  };
  messageReport: {
    create: (args: {
      data: {
        eventId: string;
        messageId: string;
        reporterRegistrationId: string;
        reportedRegistrationId: string;
        reason?: string | null;
        status?: MessageReportStatusValue;
      };
    }) => Promise<{
      id: string;
      eventId: string;
      messageId: string;
      status: MessageReportStatusValue;
      createdAt: Date;
    }>;
    findFirst: (args: {
      where: Record<string, unknown>;
      select?: Record<string, unknown>;
      include?: Record<string, unknown>;
    }) => Promise<{
      id: string;
      eventId: string;
      messageId: string;
      status: MessageReportStatusValue;
      reporterRegistrationId: string;
      reportedRegistrationId: string;
      reason?: string | null;
      message?: {
        id: string;
        body: string;
        fromRegistrationId: string;
        toRegistrationId: string;
        status: string;
        createdAt: Date;
      };
    } | null>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, string>;
      take?: number;
      include?: Record<string, unknown>;
    }) => Promise<unknown[]>;
    update: (args: {
      where: { id: string };
      data: {
        status?: MessageReportStatusValue;
        actionTaken?: string | null;
        resolutionNote?: string | null;
        resolvedByClerkId?: string | null;
        resolvedAt?: Date | null;
      };
    }) => Promise<unknown>;
  };
  auditLog: {
    create: (args: {
      data: {
        actorType: 'HUMAN' | 'API_KEY' | 'AGENT' | 'SYSTEM';
        actorId: string;
        action: string;
        entityType: string;
        entityId: string;
        diff?: Record<string, unknown> | null;
      };
    }) => Promise<{ id: string }>;
  };
};

export function resolveDailyLimit(
  eventLimit: number | null | undefined
): number {
  if (eventLimit == null || !Number.isFinite(eventLimit) || eventLimit < 1) {
    return DEFAULT_PEER_MESSAGE_DAILY_LIMIT;
  }
  return Math.min(Math.floor(eventLimit), 500);
}

/** UTC day window [start, end) for rate counting. */
export function utcDayWindow(now: Date = new Date()): {
  start: Date;
  end: Date;
} {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
}

export function normalizeReportReason(
  raw: string | null | undefined
): string | null {
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    throw new InputSecurityError('Invalid report reason.', 'invalid-type');
  }
  const cleaned = sanitizeFreeText(raw).trim();
  if (!cleaned) return null;
  if (cleaned.length > REPORT_REASON_MAX) {
    throw new InputSecurityError(
      `Reason must be ${REPORT_REASON_MAX} characters or fewer.`,
      'too-long'
    );
  }
  assertCleanOptional(cleaned);
  return cleaned;
}

/**
 * True when the recipient has blocked the sender (one-way).
 * Also true when organizer has disabled the sender's messaging.
 */
export async function assertMessagingAllowed(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    fromRegistrationId: string;
    toRegistrationId: string;
  }
): Promise<void> {
  if (args.fromRegistrationId === args.toRegistrationId) {
    throw new MessageSafetyError(
      'You cannot message yourself.',
      'self_message'
    );
  }

  const sender = await db.registration.findUnique({
    where: { id: args.fromRegistrationId },
    select: {
      id: true,
      eventId: true,
      status: true,
      peerMessagingDisabled: true,
    },
  });

  if (!sender || sender.eventId !== args.eventId) {
    throw new MessageSafetyError(
      'Your registration was not found for this event.',
      'sender_not_found'
    );
  }

  if (sender.peerMessagingDisabled === true) {
    throw new MessageSafetyError(
      'Messaging has been disabled for your registration at this event. Contact the organizers if you believe this is a mistake.',
      'sender_disabled'
    );
  }

  // Recipient blocked sender → cannot send new messages to them.
  const blockedByRecipient = await db.messageBlock.findUnique({
    where: {
      eventId_blockerRegistrationId_blockedRegistrationId: {
        eventId: args.eventId,
        blockerRegistrationId: args.toRegistrationId,
        blockedRegistrationId: args.fromRegistrationId,
      },
    },
    select: { id: true },
  });

  if (blockedByRecipient) {
    throw new MessageSafetyError(
      'You cannot message this attendee.',
      'blocked'
    );
  }
}

/**
 * Enforce per-sender daily outbound cap. Counts PENDING/DELIVERED/FAILED
 * (not BLOCKED) created in the current UTC day.
 */
export async function assertUnderDailyRateLimit(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    fromRegistrationId: string;
    now?: Date;
  }
): Promise<{ used: number; limit: number }> {
  const event = await db.event.findUnique({
    where: { id: args.eventId },
    select: { peerMessageDailyLimit: true },
  });
  const limit = resolveDailyLimit(event?.peerMessageDailyLimit ?? null);
  const { start, end } = utcDayWindow(args.now ?? new Date());

  const used = await db.attendeeMessage.count({
    where: {
      eventId: args.eventId,
      fromRegistrationId: args.fromRegistrationId,
      createdAt: { gte: start, lt: end },
      status: { in: ['PENDING', 'DELIVERED', 'FAILED'] },
    },
  });

  if (used >= limit) {
    throw new MessageSafetyError(
      `You've reached today's message limit (${limit} per day). Try again tomorrow.`,
      'rate_limited'
    );
  }

  return { used, limit };
}

/**
 * Block a peer. Suppresses undelivered (PENDING) messages from blocked → blocker.
 * Idempotent if already blocked.
 */
export async function blockPeer(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    blockerRegistrationId: string;
    blockedRegistrationId: string;
    actorClerkId?: string;
  }
): Promise<{
  blockId: string;
  created: boolean;
  suppressedCount: number;
}> {
  if (args.blockerRegistrationId === args.blockedRegistrationId) {
    throw new MessageSafetyError('You cannot block yourself.', 'self_block');
  }

  const [blocker, blocked] = await Promise.all([
    db.registration.findUnique({
      where: { id: args.blockerRegistrationId },
      select: { id: true, eventId: true, status: true },
    }),
    db.registration.findUnique({
      where: { id: args.blockedRegistrationId },
      select: { id: true, eventId: true, status: true },
    }),
  ]);

  if (!blocker || blocker.eventId !== args.eventId) {
    throw new MessageSafetyError(
      'Your registration was not found for this event.',
      'blocker_not_found'
    );
  }
  if (!blocked || blocked.eventId !== args.eventId) {
    throw new MessageSafetyError(
      'That attendee is not registered for this event.',
      'blocked_not_found'
    );
  }

  const existing = await db.messageBlock.findUnique({
    where: {
      eventId_blockerRegistrationId_blockedRegistrationId: {
        eventId: args.eventId,
        blockerRegistrationId: args.blockerRegistrationId,
        blockedRegistrationId: args.blockedRegistrationId,
      },
    },
    select: { id: true },
  });

  let blockId: string;
  let created = false;

  if (existing) {
    blockId = existing.id;
  } else {
    const row = await db.messageBlock.create({
      data: {
        eventId: args.eventId,
        blockerRegistrationId: args.blockerRegistrationId,
        blockedRegistrationId: args.blockedRegistrationId,
      },
    });
    blockId = row.id;
    created = true;
  }

  // Suppress undelivered inbound messages from the blocked party.
  const suppressed = await db.attendeeMessage.updateMany({
    where: {
      eventId: args.eventId,
      fromRegistrationId: args.blockedRegistrationId,
      toRegistrationId: args.blockerRegistrationId,
      status: 'PENDING',
    },
    data: { status: 'BLOCKED' },
  });

  if (args.actorClerkId && created) {
    await db.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId: args.actorClerkId,
        action: 'message.block',
        entityType: 'MessageBlock',
        entityId: blockId,
        diff: {
          eventId: args.eventId,
          blockerRegistrationId: args.blockerRegistrationId,
          blockedRegistrationId: args.blockedRegistrationId,
          suppressedCount: suppressed.count,
        },
      },
    });
  }

  return {
    blockId,
    created,
    suppressedCount: suppressed.count,
  };
}

/**
 * Remove a block. Only the original blocker may unblock.
 */
export async function unblockPeer(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    blockerRegistrationId: string;
    blockedRegistrationId: string;
    actorClerkId?: string;
  }
): Promise<{ removed: boolean }> {
  const existing = await db.messageBlock.findUnique({
    where: {
      eventId_blockerRegistrationId_blockedRegistrationId: {
        eventId: args.eventId,
        blockerRegistrationId: args.blockerRegistrationId,
        blockedRegistrationId: args.blockedRegistrationId,
      },
    },
    select: { id: true },
  });

  if (!existing) {
    return { removed: false };
  }

  await db.messageBlock.delete({ where: { id: existing.id } });

  if (args.actorClerkId) {
    await db.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId: args.actorClerkId,
        action: 'message.unblock',
        entityType: 'MessageBlock',
        entityId: existing.id,
        diff: {
          eventId: args.eventId,
          blockerRegistrationId: args.blockerRegistrationId,
          blockedRegistrationId: args.blockedRegistrationId,
        },
      },
    });
  }

  return { removed: true };
}

/**
 * Report a message. Reporter must be a party to the thread (typically recipient).
 */
export async function reportMessage(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    messageId: string;
    reporterRegistrationId: string;
    reason?: string | null;
    actorClerkId?: string;
  }
): Promise<{ reportId: string }> {
  let reason: string | null;
  try {
    reason = normalizeReportReason(args.reason);
  } catch (err) {
    if (err instanceof InputSecurityError) {
      throw new MessageSafetyError(err.message, 'invalid_reason');
    }
    throw err;
  }

  const message = await db.attendeeMessage.findFirst({
    where: {
      id: args.messageId,
      eventId: args.eventId,
    },
    select: {
      id: true,
      eventId: true,
      fromRegistrationId: true,
      toRegistrationId: true,
      body: true,
      status: true,
    },
  });

  if (!message) {
    throw new MessageSafetyError('Message not found.', 'message_not_found');
  }

  const isParty =
    message.fromRegistrationId === args.reporterRegistrationId ||
    message.toRegistrationId === args.reporterRegistrationId;

  if (!isParty) {
    throw new MessageSafetyError(
      'You can only report messages in your conversations.',
      'not_party'
    );
  }

  // Don't allow reporting your own outbound message as abuse of self.
  if (message.fromRegistrationId === args.reporterRegistrationId) {
    throw new MessageSafetyError(
      'You cannot report your own message.',
      'self_report'
    );
  }

  const report = await db.messageReport.create({
    data: {
      eventId: args.eventId,
      messageId: message.id,
      reporterRegistrationId: args.reporterRegistrationId,
      reportedRegistrationId: message.fromRegistrationId,
      reason,
      status: 'OPEN',
    },
  });

  if (args.actorClerkId) {
    await db.auditLog.create({
      data: {
        actorType: 'HUMAN',
        actorId: args.actorClerkId,
        action: 'message.report',
        entityType: 'MessageReport',
        entityId: report.id,
        diff: {
          eventId: args.eventId,
          messageId: message.id,
          reportedRegistrationId: message.fromRegistrationId,
        },
      },
    });
  }

  return { reportId: report.id };
}

export type ResolveReportInput = {
  eventId: string;
  reportId: string;
  action: MessageReportActionTaken;
  actorClerkId: string;
  resolutionNote?: string | null;
};

/**
 * Organizer moderation action on an open report.
 */
export async function resolveMessageReport(
  db: MessageSafetyDb,
  input: ResolveReportInput
): Promise<{
  reportId: string;
  action: MessageReportActionTaken;
  status: MessageReportStatusValue;
}> {
  const report = await db.messageReport.findFirst({
    where: {
      id: input.reportId,
      eventId: input.eventId,
    },
    select: {
      id: true,
      eventId: true,
      messageId: true,
      status: true,
      reporterRegistrationId: true,
      reportedRegistrationId: true,
      reason: true,
    },
  });

  if (!report) {
    throw new MessageSafetyError('Report not found.', 'report_not_found');
  }

  if (report.status !== 'OPEN') {
    throw new MessageSafetyError(
      'This report has already been resolved.',
      'already_resolved'
    );
  }

  let note: string | null = null;
  if (input.resolutionNote != null && String(input.resolutionNote).trim()) {
    try {
      note = normalizeReportReason(input.resolutionNote);
    } catch (err) {
      if (err instanceof InputSecurityError) {
        throw new MessageSafetyError(err.message, 'invalid_note');
      }
      throw err;
    }
  }

  const now = new Date();
  let status: MessageReportStatusValue = 'ACTIONED';

  switch (input.action) {
    case 'DISMISS':
      status = 'DISMISSED';
      break;
    case 'WARN':
      // Soft action: mark ACTIONED with WARN; does not mute sender.
      status = 'ACTIONED';
      break;
    case 'DISABLE_SENDER':
      await db.registration.update({
        where: { id: report.reportedRegistrationId },
        data: { peerMessagingDisabled: true },
      });
      status = 'ACTIONED';
      break;
    case 'REMOVE_MESSAGE':
      await db.attendeeMessage.update({
        where: { id: report.messageId },
        data: { status: 'BLOCKED' },
      });
      status = 'ACTIONED';
      break;
    default:
      throw new MessageSafetyError('Unknown moderation action.', 'bad_action');
  }

  await db.messageReport.update({
    where: { id: report.id },
    data: {
      status,
      actionTaken: input.action,
      resolutionNote: note,
      resolvedByClerkId: input.actorClerkId,
      resolvedAt: now,
    },
  });

  await db.auditLog.create({
    data: {
      actorType: 'HUMAN',
      actorId: input.actorClerkId,
      action: `message.moderation.${input.action.toLowerCase()}`,
      entityType: 'MessageReport',
      entityId: report.id,
      diff: {
        eventId: input.eventId,
        messageId: report.messageId,
        reportedRegistrationId: report.reportedRegistrationId,
        action: input.action,
        resolutionNote: note,
      },
    },
  });

  return { reportId: report.id, action: input.action, status };
}

/**
 * List open (or filtered) reports for organizer queue.
 */
export async function listMessageReports(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    status?: MessageReportStatusValue | 'ALL';
    take?: number;
  }
): Promise<unknown[]> {
  const take = Math.min(Math.max(args.take ?? 100, 1), 300);
  const status = args.status ?? 'OPEN';
  const where: Record<string, unknown> = { eventId: args.eventId };
  if (status !== 'ALL') {
    where.status = status;
  }

  return db.messageReport.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
    include: {
      message: {
        select: {
          id: true,
          body: true,
          status: true,
          createdAt: true,
          fromRegistrationId: true,
          toRegistrationId: true,
        },
      },
      reporter: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
        },
      },
      reported: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          organization: true,
          peerMessagingDisabled: true,
        },
      },
    },
  });
}

/**
 * Whether blocker currently blocks blocked (for attendee UI).
 */
export async function isBlocked(
  db: MessageSafetyDb,
  args: {
    eventId: string;
    blockerRegistrationId: string;
    blockedRegistrationId: string;
  }
): Promise<boolean> {
  const row = await db.messageBlock.findUnique({
    where: {
      eventId_blockerRegistrationId_blockedRegistrationId: {
        eventId: args.eventId,
        blockerRegistrationId: args.blockerRegistrationId,
        blockedRegistrationId: args.blockedRegistrationId,
      },
    },
    select: { id: true },
  });
  return Boolean(row);
}
