/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unified activity write-path types + pure helpers (#789 / C1).
 *
 * Backing store is `DomainEvent` (same table the organizer feed in #790
 * already reads). Do not introduce a third activity model. Call sites
 * should go through `recordActivity` in `activity-write-server.ts` only —
 * never ad-hoc `prisma.domainEvent.create` for feed-visible product events.
 *
 * Infra / outbox rows (heartbeat, link checks, 404 samples, logistics
 * notifications) may still write DomainEvent directly; they are filtered
 * out of the feed by `categoryForEventName`.
 */

import { createHash } from 'node:crypto';

import {
  categoryForEventName,
  type ActivityActorType,
  type ActivityCategory,
} from '@/lib/activity-feed';

export type { ActivityActorType, ActivityCategory };

/**
 * Canonical DomainEvent.name values for 1.0 product activity.
 * Prefixes must stay compatible with `categoryForEventName` in activity-feed.
 */
export const ACTIVITY_EVENT_NAMES = {
  registrationImported: 'registration.imported',
  registrationCompleted: 'registration.completed',
  registrationCreated: 'registration.created',
  registrationCapturedPaymentRejected: 'registration.captured_payment_rejected',
  checkInCompleted: 'checkin.completed',
  webinarRegistrantImported: 'webinar.registration.imported',
  virtualRegistrationCreated: 'virtual_registration.created',
  virtualRegistrationUpdated: 'virtual_registration.updated',
  mediaApplicationSubmitted: 'media.application.submitted',
  mediaApplicationApproved: 'media.application.approved',
  mediaApplicationDenied: 'media.application.denied',
  mediaAssetDownloaded: 'media.asset.downloaded',
  mediaAccessRevoked: 'media.access.revoked',
  /** #1248 media partner org applications + thank-you send. */
  mediaPartnerApplicationSubmitted: 'media_partner.application.submitted',
  mediaPartnerApplicationApproved: 'media_partner.application.approved',
  mediaPartnerApplicationDenied: 'media_partner.application.denied',
  mediaPartnerThankYouSent: 'media_partner.thank_you.sent',
  sponsorStageChanged: 'sponsor.stage_changed',
  sponsorOnboardingIssued: 'sponsor.onboarding.issued',
  sponsorOnboardingRedeemed: 'sponsor.onboarding.redeemed',
  sponsorOnboardingCompleted: 'sponsor.onboarding.completed',
  speakerAssetSubmitted: 'speaker.asset.submitted',
  cfpSubmitted: 'cfp.submitted',
  cfpDecided: 'cfp.decided',
  projectCreated: 'project.created',
  projectTaskCreated: 'project.task.created',
  projectTaskStatusChanged: 'project.task.status_changed',
  projectTaskAssigned: 'project.task.assigned',
  projectTaskNoteAdded: 'project.task.note_added',
  projectTaskAttachmentAdded: 'project.task.attachment_added',
  projectTaskAttachmentRemoved: 'project.task.attachment_removed',
  projectTeamMemberAdded: 'project.team_member.added',
  projectTeamMemberRemoved: 'project.team_member.removed',
  /** #973 explicit Playbook re-anchor after an event date change. */
  projectReanchored: 'project.reanchored',
} as const;

export type ActivityEventName =
  (typeof ACTIVITY_EVENT_NAMES)[keyof typeof ACTIVITY_EVENT_NAMES];

export type CapturedPaymentRefundStatus =
  | 'succeeded'
  | 'pending'
  | 'failed';

/** Honest, status-specific summary for a rejected captured payment. */
export function capturedPaymentRejectedSummary(
  subject: 'registration' | 'group order',
  refundStatus: CapturedPaymentRefundStatus
): string {
  const base = `Captured payment not confirmed: ${subject} is CANCELLED`;
  if (refundStatus === 'succeeded') return `${base} (refunded)`;
  if (refundStatus === 'pending') return `${base} (refund pending)`;
  return `${base} (REFUND FAILED — manual reconciliation required)`;
}

/** Subject kinds stored on the activity payload for feed deep-links. */
export const ACTIVITY_SUBJECT_KINDS = [
  'registration',
  'virtual_registration',
  'cfp_submission',
  'event_sponsor',
  'sponsor',
  'speaker',
  'session',
  'media_application',
  'media_asset',
  'media_partner_application',
  'project',
  'project_task',
] as const;

export type ActivitySubjectKind = (typeof ACTIVITY_SUBJECT_KINDS)[number];

export type ActivitySubject = {
  kind: ActivitySubjectKind | (string & {});
  id: string;
};

export type ActivityPayloadInput = {
  summary: string;
  subject?: ActivitySubject | null;
  /** Stable key for retry-safe writes (also stored on the payload). */
  idempotencyKey?: string | null;
  /** Extra structured fields (email, sessionId, stage, …). */
  fields?: Record<string, unknown> | null;
};

export type RecordActivityInput = {
  /** Conference scope — required for the organizer feed. */
  eventId: string;
  /** Dotted DomainEvent name (prefer ACTIVITY_EVENT_NAMES). */
  name: string;
  /** Human-readable one-liner; preferred by the feed summarizer. */
  summary: string;
  subject?: ActivitySubject | null;
  /** Free-form structured fields merged into payload (no PII secrets). */
  fields?: Record<string, unknown> | null;
  actorType?: ActivityActorType;
  actorId?: string | null;
  /**
   * When set, the DomainEvent id is derived so retries and concurrent
   * writers produce exactly one row for (eventId, name, key).
   */
  idempotencyKey?: string | null;
  /**
   * Activity is feed-visible product telemetry, not an integration outbox job.
   * Default **true** so rows do not clog pending-outbox scans
   * (`dispatchedAt: null`). Heartbeat / link-check / other infra DomainEvents
   * set their own dispatchedAt independently — product activity must not
   * look like an undelivered outbox job (adversarial residual after #807).
   */
  markDispatched?: boolean;
};

export type RecordActivityResult =
  | { ok: true; id: string; created: boolean }
  | { ok: false; error: string };

const SUMMARY_MAX = 280;
const NAME_MAX = 120;
const KEY_MAX = 200;
const SUBJECT_ID_MAX = 128;

function asTrimmedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (!t) return null;
  return t.slice(0, max);
}

/**
 * Deterministic DomainEvent primary key for idempotent activity rows.
 * Prefix keeps these distinguishable from cuid() rows in operators' eyes.
 */
export function activityRowId(
  eventId: string,
  name: string,
  idempotencyKey: string
): string {
  const digest = createHash('sha256')
    .update(`${eventId}\0${name}\0${idempotencyKey}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `act_${digest}`;
}

/**
 * Normalize call-site input into the JSON payload contract the feed reads:
 * `summary`, optional subject, idempotencyKey, plus caller fields.
 */
export function buildActivityPayload(
  input: ActivityPayloadInput
): Record<string, unknown> {
  const summary =
    asTrimmedString(input.summary, SUMMARY_MAX) ?? 'Activity recorded';
  const payload: Record<string, unknown> = { summary };

  const subject = input.subject;
  if (subject?.id && subject.kind) {
    const kind = asTrimmedString(subject.kind, 64);
    const id = asTrimmedString(subject.id, SUBJECT_ID_MAX);
    if (kind && id) {
      payload.subjectKind = kind;
      payload.subjectId = id;
      if (kind === 'registration') payload.registrationId = id;
      if (kind === 'cfp_submission') {
        payload.cfpSubmissionId = id;
        payload.submissionId = id;
      }
      if (kind === 'event_sponsor' || kind === 'sponsor') {
        payload.eventSponsorId = id;
        payload.sponsorId = id;
      }
      if (kind === 'speaker') payload.speakerId = id;
      if (kind === 'session') payload.sessionId = id;
      if (kind === 'virtual_registration') {
        payload.virtualRegistrationId = id;
      }
      if (kind === 'media_application') payload.mediaApplicationId = id;
      if (kind === 'media_asset') payload.mediaAssetId = id;
      if (kind === 'media_partner_application') {
        payload.mediaPartnerApplicationId = id;
      }
    }
  }

  const key = asTrimmedString(input.idempotencyKey ?? null, KEY_MAX);
  if (key) payload.idempotencyKey = key;

  const fields = input.fields;
  if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
    for (const [k, v] of Object.entries(fields)) {
      if (k === 'summary' || k === 'idempotencyKey') continue;
      if (v === undefined) continue;
      if (typeof v === 'string') {
        payload[k] = v.slice(0, 500);
      } else if (
        typeof v === 'number' ||
        typeof v === 'boolean' ||
        v === null
      ) {
        payload[k] = v;
      } else if (Array.isArray(v)) {
        payload[k] = v.slice(0, 50);
      } else if (typeof v === 'object') {
        payload[k] = v;
      }
    }
  }

  return payload;
}

export type NormalizedActivityWrite = {
  eventId: string;
  name: string;
  category: ActivityCategory | null;
  actorType: ActivityActorType;
  actorId: string | null;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
  rowId: string | null;
  markDispatched: boolean;
};

export function normalizeActivityWrite(
  input: RecordActivityInput
): { ok: true; value: NormalizedActivityWrite } | { ok: false; error: string } {
  const eventId = asTrimmedString(input.eventId, 128);
  if (!eventId) return { ok: false, error: 'eventId is required' };

  const name = asTrimmedString(input.name, NAME_MAX);
  if (!name) return { ok: false, error: 'name is required' };

  const summary = asTrimmedString(input.summary, SUMMARY_MAX);
  if (!summary) return { ok: false, error: 'summary is required' };

  const idempotencyKey = asTrimmedString(input.idempotencyKey ?? null, KEY_MAX);
  const actorType: ActivityActorType = input.actorType ?? 'SYSTEM';
  const actorId = asTrimmedString(input.actorId ?? null, 128);

  const payload = buildActivityPayload({
    summary,
    subject: input.subject,
    idempotencyKey,
    fields: input.fields,
  });

  return {
    ok: true,
    value: {
      eventId,
      name,
      category: categoryForEventName(name),
      actorType,
      actorId,
      payload,
      idempotencyKey,
      rowId: idempotencyKey
        ? activityRowId(eventId, name, idempotencyKey)
        : null,
      markDispatched: input.markDispatched !== false,
    },
  };
}

export function isFeedVisibleActivityName(name: string): boolean {
  return categoryForEventName(name) !== null;
}

export const VIRTUAL_REGISTRATION_SOURCES = [
  'native',
  'beehiiv_pull',
  'csv_import',
] as const;

export type VirtualRegistrationSource =
  (typeof VIRTUAL_REGISTRATION_SOURCES)[number];

export type BeehiivSyncStatus =
  | 'SUCCESS'
  | 'FAILED'
  | 'SKIPPED'
  | 'PENDING';

export type VirtualRegistrationActivityParams = {
  eventId: string;
  action: 'created' | 'updated';
  source: VirtualRegistrationSource;
  virtualRegistrationId: string;
  virtualSessionId: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  sessionTitle?: string | null;
  espSynced?: boolean | null;
  beehiivSyncStatus?: BeehiivSyncStatus | null;
  beehiivSyncError?: string | null;
  externalId?: string | null;
  actorType?: ActivityActorType;
  actorId?: string | null;
  updateKind?: string | null;
};

function personLabel(params: {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}): { attendeeName: string | null; display: string } {
  const attendeeName =
    [params.firstName, params.lastName]
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean)
      .join(' ')
      .trim() || null;
  const email =
    typeof params.email === 'string' ? params.email.trim() : '';
  return {
    attendeeName,
    display: attendeeName || email || 'Registrant',
  };
}

export function buildVirtualRegistrationActivityInput(
  params: VirtualRegistrationActivityParams
): RecordActivityInput {
  const { attendeeName, display } = personLabel(params);

  let name: string;
  if (params.action === 'created') {
    name =
      params.source === 'native'
        ? ACTIVITY_EVENT_NAMES.virtualRegistrationCreated
        : ACTIVITY_EVENT_NAMES.webinarRegistrantImported;
  } else {
    name = ACTIVITY_EVENT_NAMES.virtualRegistrationUpdated;
  }

  const syncStatus: BeehiivSyncStatus =
    params.beehiivSyncStatus ??
    (params.espSynced ? 'SUCCESS' : 'PENDING');

  let summary: string;
  if (syncStatus === 'FAILED') {
    summary = params.beehiivSyncError
      ? `${display} — Beehiiv sync failed: ${params.beehiivSyncError}`
      : `${display} — Beehiiv sync failed`;
  } else if (params.action === 'created') {
    if (params.source === 'beehiiv_pull') {
      summary = `${display} registered for webinar (Beehiiv)`;
    } else if (params.source === 'csv_import') {
      summary = `${display} imported to webinar (CSV)`;
    } else {
      summary = `${display} registered for webinar`;
    }
  } else if (syncStatus === 'SUCCESS' && params.updateKind?.includes('esp')) {
    summary = `${display} — Beehiiv sync succeeded`;
  } else {
    summary = `${display} — webinar registration updated`;
  }

  const idempotencyKey =
    params.action === 'created'
      ? `${name}:${params.virtualRegistrationId}`
      : `${name}:${params.virtualRegistrationId}:${params.updateKind ?? syncStatus}`;

  return {
    eventId: params.eventId,
    name,
    summary: summary.slice(0, 280),
    subject: {
      kind: 'virtual_registration',
      id: params.virtualRegistrationId,
    },
    fields: {
      virtualSessionId: params.virtualSessionId,
      sessionId: params.virtualSessionId,
      sessionTitle: params.sessionTitle ?? null,
      firstName: params.firstName ?? null,
      lastName: params.lastName ?? null,
      attendeeName,
      email: params.email ?? null,
      source: params.source,
      espSynced: params.espSynced ?? false,
      beehiivSyncStatus: syncStatus,
      beehiivSyncError: params.beehiivSyncError ?? null,
      externalId: params.externalId ?? null,
    },
    actorType: params.actorType ?? 'SYSTEM',
    actorId: params.actorId ?? null,
    idempotencyKey,
  };
}
