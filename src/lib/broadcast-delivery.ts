/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Organizer broadcast fan-out (#1608 Finding 1, round 5).
 *
 * The request path persists Broadcast + PENDING BroadcastRecipient rows, then
 * enqueues `broadcast/send.requested` with a deterministic event `id`
 * (`broadcast-send-${broadcast.id}`). Inngest deduplicates that id for 24h, so
 * a P2002 retry of `sendBroadcast` can safely re-send the same event if the
 * first enqueue never reached Inngest.
 *
 * The orchestrator lists PENDING ids and `step.sendEvent`s one
 * `broadcast/chunk.deliver` per bounded chunk. The chunk function splits
 * per-recipient work into two memoized steps (claim, then send+mark) and
 * finalizes if nothing remains unresolved.
 *
 * Correctness is the atomic per-row claim (PENDING → in-flight), not Inngest
 * concurrency/singleton. Two overlapping runs may both be in progress; the
 * loser of `updateMany` (count === 0) skips the provider call unless the
 * same run-scoped ownership token already owns the row (uncheckpointed
 * self-retry of that function run). A different function run cannot
 * self-recognize another run's claim.
 *
 * Claim and send are separate Inngest steps so a crash after the claim
 * commits retries only the send. The send step re-reads live ownership
 * immediately before the provider call: Inngest "Rerun from step" can
 * restore a memoized `claimed=true` without re-running the claim, so the
 * send must not trust that boolean alone. Residual window: a crash after
 * the provider accepts a send and before markRecipient commits can
 * double-send that one row on retry (documented at-least-once). Exhausted
 * send retries mark THIS run's still-claimed rows FAILED via onFailure
 * (scoped to `claimedByStepId` prefix `${originalFailedRunId}:`) rather
 * than leaving them SCHEDULED or terminalizing another run's claim. The
 * stuck-SENDING watchdog is the safety net for a broadcast that never
 * finalizes.
 */

import 'server-only';

import type { Prisma } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import {
  formatSmsMessage,
  MAX_BROADCAST_RECIPIENTS,
  MESSAGEABLE_VOLUNTEER_STATUSES,
  summarizeDeliveryOutcomes,
  type DeliveryOutcome,
} from '@/lib/broadcasts';
import {
  BROADCAST_COMM_CATEGORY,
  canSend,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';
import { prisma } from '@/lib/db';
import {
  prepareEmailContent,
  type EmailBodyFormat,
} from '@/lib/email-content';
import { notifyDiscordAnnouncement } from '@/lib/integrations/discord-notifications';
import { parseStoredIntegrationConfig } from '@/lib/integrations/config-fields';
import { notifySlackAnnouncement } from '@/lib/integrations/slack-notifications';
import { sendEmail } from '@/lib/resend';
import { resolveReplyToFromIntegration } from '@/lib/reply-to';
import { resolveBroadcastFrom } from '@/lib/broadcast-from';
import {
  normalizeTicketRoleKind,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import { sendSms } from '@/lib/twilio';

export const BROADCAST_SEND_REQUESTED = 'broadcast/send.requested' as const;
export const BROADCAST_CHUNK_DELIVER = 'broadcast/chunk.deliver' as const;

export type BroadcastSendRequestedData = {
  broadcastId: string;
  eventId: string;
};

export type BroadcastChunkDeliverData = {
  broadcastId: string;
  eventId: string;
  chunkIndex: number;
  recipientIds: string[];
};

export function broadcastSendEventId(broadcastId: string): string {
  return `broadcast-send-${broadcastId}`;
}

export function broadcastChunkEventId(
  broadcastId: string,
  chunkIndex: number,
  firstRecipientId: string
): string {
  return `broadcast-chunk-${broadcastId}-${chunkIndex}-${firstRecipientId}`;
}

/**
 * Recipients per chunk-function run.
 *
 * Each chunk run spends 2 `step.run`s per recipient (claim, then send+mark)
 * plus 3 fixed steps (load context, hydrate rows, maybe-finalize). Inngest's
 * hard ceiling is 1,000 steps per function run. Target is 100–200 steps, not
 * 999:
 *
 *   80 recipients × 2 steps + 3 fixed = 163 steps
 *
 * A 950-recipient EMAIL broadcast fans out into 12 chunk events rather than
 * ~1,001 steps in one run. `sendEmail` still paces against the team-wide
 * Resend cap (`waitForResendSendSlot`, 8/s); this constant is a step-budget
 * bound, not the rate limiter.
 */
export const BROADCAST_DELIVERY_CHUNK_SIZE = 80;

/** EMAIL+SMS rows for the 1_000-recipient cap. */
export const BROADCAST_DELIVERY_MAX_CHUNKS = Math.ceil(
  (MAX_BROADCAST_RECIPIENTS * 2) / BROADCAST_DELIVERY_CHUNK_SIZE
);

/**
 * In-flight claim marker on BroadcastRecipient.
 *
 * CommStatus has no SENDING. SCHEDULED is the existing unused-for-broadcasts
 * value: it leaves PENDING so a second claim's `updateMany` matches 0 rows.
 * `claimedByStepId` stores the run-scoped ownership token
 * (`${runId}:${claimStepId}`) so a retry of the same function run can
 * self-recognize an uncheckpointed win, while a separate run cannot.
 */
export const BROADCAST_RECIPIENT_CLAIM_STATUS = 'SCHEDULED' as const;

/** Written onto a claimed row when the send step exhausts Inngest retries. */
export const BROADCAST_SEND_RETRIES_EXHAUSTED_REASON =
  'Delivery retries exhausted' as const;

/**
 * P2002 recovery of a SENDING broadcast that never persisted recipient
 * rows. Fail loud so the orchestrator cannot finalize an empty send.
 */
export const BROADCAST_EMPTY_RECIPIENTS_ERROR =
  'This broadcast has no recipient rows to deliver. It was marked failed so an empty send is not finalized as successful.';

export type BroadcastRecipientCreateInput = {
  registrationId: string | null;
  name: string;
  email: string;
  phone?: string | null;
  channel: 'EMAIL' | 'SMS';
};

export type PersistBroadcastWithRecipientsInput = {
  requestId: string;
  eventId: string;
  channel: 'EMAIL' | 'SMS' | 'BOTH';
  subject: string | null;
  body: string;
  smsBody: string | null;
  audience: Prisma.InputJsonValue;
  audienceLabel: string;
  recipientCount: number;
  createdBy: string;
};

/**
 * Persist the Broadcast row and its recipient rows in one transaction so
 * a SENDING broadcast cannot exist with zero recipients (P2002 retry would
 * otherwise enqueue delivery that finalizes from an empty set).
 */
export async function persistBroadcastWithRecipients(
  data: PersistBroadcastWithRecipientsInput,
  pendingRows: BroadcastRecipientCreateInput[]
): Promise<{ id: string }> {
  return prisma.$transaction(async (tx) => {
    const created = await tx.broadcast.create({
      data: { ...data, status: 'SENDING' },
      select: { id: true },
    });
    if (pendingRows.length === 0) {
      await tx.broadcast.update({
        where: { id: created.id },
        data: {
          status: 'FAILED',
          failedCount: 0,
          emailSent: 0,
          smsSent: 0,
          sentAt: new Date(),
        },
      });
      return created;
    }
    await tx.broadcastRecipient.createMany({
      data: pendingRows.map((row) => ({
        ...row,
        broadcastId: created.id,
      })),
    });
    return created;
  });
}

/**
 * Defense in depth for a historical SENDING row with no recipients.
 * Returns true when the row was marked FAILED (caller must not enqueue).
 */
export async function failSendingBroadcastWithoutRecipients(
  broadcastId: string,
  recipientCount: number
): Promise<boolean> {
  const recipientRowCount = await prisma.broadcastRecipient.count({
    where: { broadcastId },
  });
  if (recipientRowCount > 0) return false;
  await prisma.broadcast.updateMany({
    where: { id: broadcastId, status: 'SENDING' },
    data: {
      status: 'FAILED',
      failedCount: recipientCount,
      emailSent: 0,
      smsSent: 0,
      sentAt: new Date(),
    },
  });
  return true;
}

const UNRESOLVED_RECIPIENT_STATUSES = [
  'PENDING',
  BROADCAST_RECIPIENT_CLAIM_STATUS,
] as const;

const STORED_HTML_TAG_RE =
  /<(p|br|strong|em|h1|h2|h3|ul|ol|li|blockquote|a|hr)\b/i;

function inferStoredEmailFormat(body: string): EmailBodyFormat {
  return STORED_HTML_TAG_RE.test(body) ? 'html' : 'plain';
}

export type BroadcastDeliveryContext = {
  broadcastId: string;
  eventId: string;
  eventName: string;
  eventSlug: string;
  audienceLabel: string;
  subject: string;
  html: string;
  text: string;
  from: string;
  smsText: string;
  resendConfig: Record<string, string>;
};

export type LoadBroadcastDeliveryResult =
  | { ok: true; context: BroadcastDeliveryContext }
  | { ok: false; skipped: true; reason: string };

type RecipientMarkKey = {
  registrationId: string | null;
  email: string;
};

/**
 * One PENDING delivery row plus the reply-to role the original
 * `ResolvedRecipient.roleKind` would have carried.
 */
export type PendingBroadcastDeliveryRow = {
  id: string;
  registrationId: string | null;
  email: string | null;
  phone: string | null;
  channel: 'EMAIL' | 'SMS';
  roleKind: TicketRoleKind;
};

/**
 * Ownership token written to `BroadcastRecipient.claimedByStepId`.
 *
 * `runId` is Inngest `BaseContext.runId` (the function-run id): stable across
 * retries of one run, distinct across separate runs. Combined with the
 * deterministic claim-step id so a same-run uncheckpointed retry still
 * self-recognizes, while an operator rerun cannot.
 */
export function broadcastRecipientOwnershipToken(
  runId: string,
  stepId: string
): string {
  return `${runId}:${stepId}`;
}

/** Prefix of `claimedByStepId` for every claim owned by one Inngest run. */
export function broadcastRecipientOwnershipTokenPrefix(runId: string): string {
  return `${runId}:`;
}

/**
 * Atomically claim one PENDING row for sending. `stepId` is the deterministic
 * Inngest claim-step id for this recipient (stable across retries of the
 * same step). `runId` is Inngest's function-run identifier (stable across
 * retries of one run, distinct across separate runs). Returns true when this
 * attempt won the row, or when this same run already owns the in-flight
 * claim (uncheckpointed prior success). A different run, a different owner,
 * or a row already SENT/FAILED, returns false — do not send.
 */
export async function claimBroadcastRecipient(
  recipientId: string,
  stepId: string,
  runId: string
): Promise<boolean> {
  const ownershipToken = broadcastRecipientOwnershipToken(runId, stepId);
  const result = await prisma.broadcastRecipient.updateMany({
    where: { id: recipientId, status: 'PENDING' },
    data: {
      status: BROADCAST_RECIPIENT_CLAIM_STATUS,
      claimedByStepId: ownershipToken,
    },
  });
  if (result.count === 1) return true;

  const owned = await prisma.broadcastRecipient.findFirst({
    where: {
      id: recipientId,
      status: BROADCAST_RECIPIENT_CLAIM_STATUS,
      claimedByStepId: ownershipToken,
    },
    select: { id: true },
  });
  return owned !== null;
}

export function chunkBroadcastRecipientIds(
  recipientIds: string[],
  chunkSize: number = BROADCAST_DELIVERY_CHUNK_SIZE
): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < recipientIds.length; index += chunkSize) {
    chunks.push(recipientIds.slice(index, index + chunkSize));
  }
  return chunks;
}

export async function markRecipient(
  broadcastId: string,
  recipient: RecipientMarkKey,
  channel: 'EMAIL' | 'SMS',
  success: boolean,
  error?: string
) {
  const data = {
    status: success ? ('SENT' as const) : ('FAILED' as const),
    error: success ? null : error?.slice(0, 200) || 'Delivery failed',
  };
  if (recipient.registrationId) {
    await prisma.broadcastRecipient.updateMany({
      where: {
        broadcastId,
        registrationId: recipient.registrationId,
        channel,
      },
      data,
    });
    return;
  }
  await prisma.broadcastRecipient.updateMany({
    where: {
      broadcastId,
      registrationId: null,
      email: recipient.email,
      channel,
    },
    data,
  });
}

export async function loadBroadcastDeliveryContext(
  broadcastId: string
): Promise<LoadBroadcastDeliveryResult> {
  const broadcast = await prisma.broadcast.findUnique({
    where: { id: broadcastId },
    select: {
      id: true,
      status: true,
      channel: true,
      subject: true,
      body: true,
      smsBody: true,
      audienceLabel: true,
      eventId: true,
      event: { select: { id: true, name: true, slug: true } },
    },
  });

  if (!broadcast) {
    return { ok: false, skipped: true, reason: 'not_found' };
  }
  if (broadcast.status !== 'SENDING') {
    return { ok: false, skipped: true, reason: 'not_sending' };
  }

  const wantsEmail =
    broadcast.channel === 'EMAIL' || broadcast.channel === 'BOTH';
  const format = inferStoredEmailFormat(broadcast.body);
  const content = prepareEmailContent(
    broadcast.body,
    wantsEmail ? format : 'plain'
  );
  if (!content.ok) {
    throw new Error(
      `Stored broadcast body could not be prepared for delivery (${content.error})`
    );
  }

  const smsText = formatSmsMessage(
    broadcast.event.name,
    broadcast.smsBody || content.text
  );

  const resendConfig = await loadEventResendConfig(broadcast.event.id);

  return {
    ok: true,
    context: {
      broadcastId: broadcast.id,
      eventId: broadcast.event.id,
      eventName: broadcast.event.name,
      eventSlug: broadcast.event.slug,
      audienceLabel: broadcast.audienceLabel,
      subject: broadcast.subject ?? '',
      html: content.html,
      text: content.text,
      from: resolveBroadcastFrom(broadcast.event.name, resendConfig),
      smsText,
      resendConfig,
    },
  };
}

/**
 * The event's stored Resend integration config (From, Reply-To routing).
 * Never throws: a missing or unreadable config is an empty map.
 */
export async function loadEventResendConfig(
  eventId: string
): Promise<Record<string, string>> {
  try {
    const resendIntegration = await prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: { eventId, integrationId: 'resend' },
      },
      select: { config: true },
    });
    return parseStoredIntegrationConfig(resendIntegration?.config, 'resend');
  } catch {
    return {};
  }
}

function normalizeLookupEmail(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/**
 * Restore the original `ResolvedRecipient.roleKind` used for reply-to:
 * attendees from Registration.ticketType, volunteers → VOLUNTEER, sponsors
 * (and anyone else without a registration) → ATTENDEE. BroadcastRecipient
 * has no roleKind/source column, so volunteer vs sponsor is recovered by
 * event-scoped email lookup. A volunteer who is also a sponsor keeps
 * ATTENDEE — `dedupeRecipientsByEmail` prefers sponsor over volunteer.
 */
function roleKindForRecipient(
  registrationId: string | null,
  email: string | null,
  ticketByRegistrationId: Map<
    string,
    { roleKind: string | null; isVendor: boolean | null }
  >,
  volunteerEmails: Set<string>,
  sponsorEmails: Set<string>
): TicketRoleKind {
  if (registrationId) {
    const ticket = ticketByRegistrationId.get(registrationId);
    const vendorFallback = ticket?.isVendor === true ? 'VENDOR' : 'ATTENDEE';
    return normalizeTicketRoleKind(ticket?.roleKind ?? vendorFallback);
  }
  const key = normalizeLookupEmail(email);
  if (key && volunteerEmails.has(key) && !sponsorEmails.has(key)) {
    return 'VOLUNTEER';
  }
  return 'ATTENDEE';
}

async function loadTicketTypesForChunk(
  registrationIds: string[]
): Promise<Map<string, { roleKind: string | null; isVendor: boolean | null }>> {
  const ticketByRegistrationId = new Map<
    string,
    { roleKind: string | null; isVendor: boolean | null }
  >();
  if (registrationIds.length === 0) return ticketByRegistrationId;

  const registrations = await prisma.registration.findMany({
    where: { id: { in: registrationIds } },
    select: {
      id: true,
      ticketType: { select: { roleKind: true, isVendor: true } },
    },
  });
  for (const row of registrations) {
    ticketByRegistrationId.set(row.id, {
      roleKind: row.ticketType?.roleKind ?? null,
      isVendor: row.ticketType?.isVendor ?? null,
    });
  }
  return ticketByRegistrationId;
}

async function loadVolunteerEmailsForChunk(
  eventId: string,
  emails: string[]
): Promise<Set<string>> {
  const volunteerEmails = new Set<string>();
  if (emails.length === 0) return volunteerEmails;
  const rows = await prisma.volunteerSignup.findMany({
    where: {
      eventId,
      email: { in: emails, mode: 'insensitive' },
      status: { in: [...MESSAGEABLE_VOLUNTEER_STATUSES] },
    },
    select: { email: true },
  });
  for (const row of rows) {
    const key = normalizeLookupEmail(row.email);
    if (key) volunteerEmails.add(key);
  }
  return volunteerEmails;
}

async function loadSponsorEmailsForChunk(
  eventId: string,
  emails: string[]
): Promise<Set<string>> {
  const sponsorEmails = new Set<string>();
  if (emails.length === 0) return sponsorEmails;
  const rows = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      OR: [
        {
          sponsor: { contactEmail: { in: emails, mode: 'insensitive' } },
        },
        {
          sponsor: {
            contacts: {
              some: { email: { in: emails, mode: 'insensitive' } },
            },
          },
        },
      ],
    },
    select: {
      sponsor: {
        select: {
          contactEmail: true,
          contacts: {
            where: { isPrimary: true },
            take: 1,
            select: { email: true },
          },
        },
      },
    },
  });
  for (const row of rows) {
    const embedded = normalizeLookupEmail(row.sponsor.contactEmail);
    if (embedded) sponsorEmails.add(embedded);
    const primary = normalizeLookupEmail(row.sponsor.contacts[0]?.email);
    if (primary) sponsorEmails.add(primary);
  }
  return sponsorEmails;
}

type RecipientRowRecord = {
  id: string;
  registrationId: string | null;
  email: string | null;
  phone: string | null;
  channel: string;
};

async function hydrateDeliveryRows(
  context: BroadcastDeliveryContext,
  pending: RecipientRowRecord[]
): Promise<PendingBroadcastDeliveryRow[]> {
  if (pending.length === 0) return [];

  const registrationIds = [
    ...new Set(
      pending
        .map((row) => row.registrationId)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const unregisteredEmails = [
    ...new Set(
      pending
        .filter((row) => !row.registrationId)
        .map((row) => row.email?.trim())
        .filter((email): email is string => Boolean(email))
    ),
  ];

  const [ticketByRegistrationId, volunteerEmails, sponsorEmails] =
    await Promise.all([
      loadTicketTypesForChunk(registrationIds),
      loadVolunteerEmailsForChunk(context.eventId, unregisteredEmails),
      loadSponsorEmailsForChunk(context.eventId, unregisteredEmails),
    ]);

  return pending.map((row) => ({
    id: row.id,
    registrationId: row.registrationId,
    email: row.email,
    phone: row.phone,
    channel: row.channel === 'SMS' ? 'SMS' : 'EMAIL',
    roleKind: roleKindForRecipient(
      row.registrationId,
      row.email,
      ticketByRegistrationId,
      volunteerEmails,
      sponsorEmails
    ),
  }));
}

const RECIPIENT_ROW_SELECT = {
  id: true,
  registrationId: true,
  email: true,
  phone: true,
  channel: true,
} as const;

/**
 * Page of PENDING delivery rows with reply-to role already resolved.
 * Always re-queries status PENDING — never a start-of-run snapshot.
 */
export async function listPendingBroadcastRecipients(
  context: BroadcastDeliveryContext,
  chunkSize: number = BROADCAST_DELIVERY_CHUNK_SIZE
): Promise<PendingBroadcastDeliveryRow[]> {
  const pending = await prisma.broadcastRecipient.findMany({
    where: { broadcastId: context.broadcastId, status: 'PENDING' },
    select: RECIPIENT_ROW_SELECT,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: chunkSize,
  });
  return hydrateDeliveryRows(context, pending);
}

export async function listPendingBroadcastRecipientIds(
  broadcastId: string
): Promise<string[]> {
  const rows = await prisma.broadcastRecipient.findMany({
    where: { broadcastId, status: 'PENDING' },
    select: { id: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: MAX_BROADCAST_RECIPIENTS * 2,
  });
  return rows.map((row) => row.id);
}

export async function listBroadcastDeliveryRowsByIds(
  context: BroadcastDeliveryContext,
  recipientIds: string[]
): Promise<PendingBroadcastDeliveryRow[]> {
  if (recipientIds.length === 0) return [];
  const rows = await prisma.broadcastRecipient.findMany({
    where: { id: { in: recipientIds } },
    select: RECIPIENT_ROW_SELECT,
  });
  const hydrated = await hydrateDeliveryRows(context, rows);
  const byId = new Map(hydrated.map((row) => [row.id, row]));
  return recipientIds.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

export type DeliverBroadcastRecipientResult = {
  id: string;
  success: boolean;
  skipped: boolean;
};

/**
 * Live ownership check used by the send step immediately before the
 * provider call. Status must still be the in-flight claim marker, and
 * `claimedByStepId` must still equal this run's token. Do not trust a
 * memoized `claimed=true` from an earlier Inngest step: "Rerun from step"
 * restores that boolean without re-executing the claim.
 */
export async function broadcastRecipientSendStillOwned(
  recipientId: string,
  ownershipToken: string
): Promise<boolean> {
  if (!recipientId || !ownershipToken) return false;
  const owned = await prisma.broadcastRecipient.findFirst({
    where: {
      id: recipientId,
      status: BROADCAST_RECIPIENT_CLAIM_STATUS,
      claimedByStepId: ownershipToken,
    },
    select: { id: true },
  });
  return owned !== null;
}

/**
 * Provider-send + markRecipient for a row this run already claimed.
 * Throws when the provider throws so the Inngest send step retries; does
 * not claim. Re-verifies live SCHEDULED + this-run ownership immediately
 * before any provider call: a replayed/memoized claim result is not
 * enough. Already SENT/FAILED, or a different run's token, skips.
 * A crash after the provider accepts and before markRecipient commits is
 * the documented at-least-once residual for that one row.
 */
export async function sendAndMarkBroadcastRecipient(
  context: BroadcastDeliveryContext,
  row: PendingBroadcastDeliveryRow,
  ownershipToken: string
): Promise<DeliverBroadcastRecipientResult> {
  const stillOwned = await broadcastRecipientSendStillOwned(
    row.id,
    ownershipToken
  );
  if (!stillOwned) {
    return { id: row.id, success: false, skipped: true };
  }

  const channel: 'EMAIL' | 'SMS' = row.channel === 'SMS' ? 'SMS' : 'EMAIL';
  const markKey: RecipientMarkKey = {
    registrationId: row.registrationId,
    email: row.email ?? '',
  };

  if (channel === 'EMAIL') {
    const to = row.email?.trim();
    if (!to) {
      await markRecipient(
        context.broadcastId,
        markKey,
        'EMAIL',
        false,
        'Missing email'
      );
      return { id: row.id, success: false, skipped: false };
    }
    const replyTo = resolveReplyToFromIntegration(
      row.roleKind,
      context.resendConfig
    );
    const result = await sendEmail({
      to,
      subject: context.subject,
      html: context.html,
      text: context.text,
      from: context.from,
      ...(replyTo ? { replyTo } : {}),
    });
    await markRecipient(
      context.broadcastId,
      markKey,
      'EMAIL',
      result.success,
      result.error
    );
    return { id: row.id, success: result.success, skipped: false };
  }

  const to = row.phone?.trim();
  if (!to) {
    await markRecipient(
      context.broadcastId,
      markKey,
      'SMS',
      false,
      'Missing phone'
    );
    return { id: row.id, success: false, skipped: false };
  }
  // Send-time re-check: STOP after enqueue must still block (TCPA).
  const allowed = await canSend(
    row.email ?? '',
    'sms',
    BROADCAST_COMM_CATEGORY,
    prisma as unknown as CommPreferenceDb
  );
  if (!allowed) {
    await markRecipient(
      context.broadcastId,
      markKey,
      'SMS',
      false,
      'Recipient opted out of SMS'
    );
    return { id: row.id, success: false, skipped: false };
  }
  const result = await sendSms({ to, body: context.smsText });
  await markRecipient(
    context.broadcastId,
    markKey,
    'SMS',
    result.success,
    result.error
  );
  return { id: row.id, success: result.success, skipped: false };
}

/**
 * Mark claimed-but-unsent rows FAILED so they are not left SCHEDULED after
 * the send step exhausts Inngest retries. SENT/FAILED rows are untouched.
 *
 * Scoped to the original failed run only: `claimedByStepId` must start
 * with `${originalFailedRunId}:` (see `broadcastRecipientOwnershipToken`).
 * Inngest's `onFailure` payload carries that id as `event.data.run_id`
 * (`FailureEventPayload` in `node_modules/inngest/types.d.ts`). Blanket-
 * failing every SCHEDULED row in `recipientIds` would terminalize a
 * different run's uncheckpointed claim on a shared chunk list.
 *
 * Two separate runs cannot both self-recognize the same claim; the second
 * gets `claimed=false` and does not send. onFailure of run B must not
 * FAIL run A's still-owned SCHEDULED row.
 */
export async function failUnresolvedClaimedBroadcastRecipients(
  broadcastId: string,
  recipientIds: string[],
  originalFailedRunId: string,
  reason: string = BROADCAST_SEND_RETRIES_EXHAUSTED_REASON
): Promise<number> {
  if (recipientIds.length === 0) return 0;
  const runId = originalFailedRunId.trim();
  if (!runId) return 0;
  const error = (reason.trim() || BROADCAST_SEND_RETRIES_EXHAUSTED_REASON).slice(
    0,
    200
  );
  const result = await prisma.broadcastRecipient.updateMany({
    where: {
      broadcastId,
      id: { in: recipientIds },
      status: BROADCAST_RECIPIENT_CLAIM_STATUS,
      claimedByStepId: {
        startsWith: broadcastRecipientOwnershipTokenPrefix(runId),
      },
    },
    data: { status: 'FAILED', error },
  });
  return result.count;
}

/**
 * Atomic-claim + provider-send + markRecipient for one delivery row.
 * Lib-level helper (chunk drain tests). The Inngest chunk worker splits
 * claim and send into two memoized `step.run`s instead of calling this.
 * A lost claim (count === 0) is a no-op: do not send.
 */
export async function deliverBroadcastRecipient(
  context: BroadcastDeliveryContext,
  row: PendingBroadcastDeliveryRow
): Promise<DeliverBroadcastRecipientResult> {
  const stepId = `lib-claim-${row.id}`;
  const runId = crypto.randomUUID();
  const claimed = await claimBroadcastRecipient(row.id, stepId, runId);
  if (!claimed) {
    return { id: row.id, success: false, skipped: true };
  }
  return sendAndMarkBroadcastRecipient(
    context,
    row,
    broadcastRecipientOwnershipToken(runId, stepId)
  );
}

/**
 * Drain up to `chunkSize` PENDING recipient rows and send them.
 * Kept for lib-level tests; the Inngest worker does not call this — the
 * chunk function hydrates its event's ids then claim+send `step.run`s
 * per row.
 */
export async function deliverPendingBroadcastChunk(
  context: BroadcastDeliveryContext,
  chunkSize: number = BROADCAST_DELIVERY_CHUNK_SIZE
): Promise<{ processed: number }> {
  const pending = await listPendingBroadcastRecipients(context, chunkSize);
  if (pending.length === 0) return { processed: 0 };
  await Promise.all(
    pending.map((row) => deliverBroadcastRecipient(context, row))
  );
  return { processed: pending.length };
}

const SUCCESS_STATUSES = new Set([
  'SENT',
  'DELIVERED',
  'OPENED',
  'CLICKED',
]);

export async function countUnresolvedBroadcastRecipients(
  broadcastId: string
): Promise<number> {
  return prisma.broadcastRecipient.count({
    where: {
      broadcastId,
      status: { in: [...UNRESOLVED_RECIPIENT_STATUSES] },
    },
  });
}

export type BroadcastFinalizationResult =
  | { finalized: false; remaining: number }
  | { finalized: false; remaining: 0; skipped: 'already_finalized' }
  | {
      finalized: true;
      remaining: 0;
      emailSent: number;
      smsSent: number;
      failed: number;
      status: 'SENT' | 'PARTIAL' | 'FAILED';
      notified: boolean;
    };

/**
 * Rollup from ALL recipient rows for this broadcast, not this-run outcomes.
 * Crash-resume would otherwise write a wrong PARTIAL/FAILED from a partial
 * drain. Then notify Slack/Discord when at least one message was sent.
 *
 * Status transition is `updateMany` where Broadcast.status is still SENDING
 * so two chunks finishing near-simultaneously apply the rollup once.
 */
export async function tryFinalizeBroadcastDelivery(
  context: BroadcastDeliveryContext
): Promise<BroadcastFinalizationResult> {
  const remaining = await countUnresolvedBroadcastRecipients(
    context.broadcastId
  );
  if (remaining > 0) {
    return { finalized: false, remaining };
  }

  const rows = await prisma.broadcastRecipient.findMany({
    where: { broadcastId: context.broadcastId },
    select: { channel: true, status: true },
  });

  const outcomes: DeliveryOutcome[] = [];
  for (const row of rows) {
    if (row.channel !== 'EMAIL' && row.channel !== 'SMS') continue;
    outcomes.push({
      channel: row.channel,
      success: SUCCESS_STATUSES.has(row.status),
    });
  }

  const summary = summarizeDeliveryOutcomes(outcomes);
  const applied = await prisma.broadcast.updateMany({
    where: { id: context.broadcastId, status: 'SENDING' },
    data: {
      emailSent: summary.emailSent,
      smsSent: summary.smsSent,
      failedCount: summary.failed,
      status: summary.status,
      sentAt: new Date(),
    },
  });
  if (applied.count !== 1) {
    return { finalized: false, remaining: 0, skipped: 'already_finalized' };
  }

  let notified = false;
  if (summary.emailSent + summary.smsSent > 0) {
    await notifySlackAnnouncement({
      eventId: context.eventId,
      eventName: context.eventName,
      broadcastId: context.broadcastId,
      subject: context.subject,
      body: context.text,
      audienceLabel: context.audienceLabel,
    });
    await notifyDiscordAnnouncement({
      eventId: context.eventId,
      eventName: context.eventName,
      broadcastId: context.broadcastId,
      subject: context.subject,
      body: context.text,
      audienceLabel: context.audienceLabel,
    });
    notified = true;
  }

  revalidatePath(`/organizer/events/${context.eventSlug}/messaging`);
  return { finalized: true, remaining: 0, ...summary, notified };
}

/** Summary-shaped wrapper around `tryFinalizeBroadcastDelivery`. */
export async function rollupBroadcastDelivery(
  context: BroadcastDeliveryContext
): Promise<{
  emailSent: number;
  smsSent: number;
  failed: number;
  status: 'SENT' | 'PARTIAL' | 'FAILED';
  notified: boolean;
}> {
  const result = await tryFinalizeBroadcastDelivery(context);
  if (!result.finalized) {
    return {
      emailSent: 0,
      smsSent: 0,
      failed: 0,
      status: 'FAILED',
      notified: false,
    };
  }
  return {
    emailSent: result.emailSent,
    smsSent: result.smsSent,
    failed: result.failed,
    status: result.status,
    notified: result.notified,
  };
}
