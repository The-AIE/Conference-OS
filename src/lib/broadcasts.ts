/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma, RegistrationStatus } from '@prisma/client';

export const BROADCAST_CHANNELS = ['EMAIL', 'SMS', 'BOTH'] as const;
export type BroadcastChannel = (typeof BROADCAST_CHANNELS)[number];

export const CHECKED_IN_FILTERS = [
  'all',
  'checked_in',
  'not_checked_in',
] as const;
export type CheckedInFilter = (typeof CHECKED_IN_FILTERS)[number];

export const MESSAGEABLE_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'CHECKED_IN',
] as const satisfies readonly RegistrationStatus[];

export const MAX_BROADCAST_RECIPIENTS = 1_000;
const MAX_SELECTOR_IDS = 1_000;

export type AudienceMode = 'segment' | 'individual' | 'saved_segment';

export interface AudienceSelector {
  mode: AudienceMode;
  ticketTypeIds: string[];
  statuses: RegistrationStatus[];
  checkedIn: CheckedInFilter;
  individualIds: string[];
  /** Event-owned SavedSegment id when mode is saved_segment (#472). */
  savedSegmentId: string | null;
}

type ParseResult =
  | { ok: true; value: AudienceSelector }
  | { ok: false; error: string };

function uniqueStrings(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return null;
  }
  return [...new Set(value.map((item) => item.trim()).filter(Boolean))];
}

function optionalId(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || null;
}

export function parseAudienceSelector(input: unknown): ParseResult {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'Choose a valid audience' };
  }

  const raw = input as Record<string, unknown>;
  if (
    raw.mode !== 'segment' &&
    raw.mode !== 'individual' &&
    raw.mode !== 'saved_segment'
  ) {
    return { ok: false, error: 'Choose a valid audience mode' };
  }

  const ticketTypeIds = uniqueStrings(raw.ticketTypeIds);
  const statuses = uniqueStrings(raw.statuses);
  const individualIds = uniqueStrings(raw.individualIds);
  const savedSegmentId = optionalId(raw.savedSegmentId);
  if (
    !ticketTypeIds ||
    !statuses ||
    !individualIds ||
    savedSegmentId === undefined
  ) {
    return { ok: false, error: 'Audience filters must be lists of IDs or statuses' };
  }
  if (
    ticketTypeIds.length > MAX_SELECTOR_IDS ||
    individualIds.length > MAX_SELECTOR_IDS
  ) {
    return { ok: false, error: 'Audience selection is too large' };
  }
  if (
    statuses.some(
      (status) =>
        !MESSAGEABLE_STATUSES.includes(
          status as (typeof MESSAGEABLE_STATUSES)[number]
        )
    )
  ) {
    return { ok: false, error: 'Audience contains an invalid registration status' };
  }

  const checkedIn = raw.checkedIn ?? 'all';
  if (
    !CHECKED_IN_FILTERS.includes(
      checkedIn as (typeof CHECKED_IN_FILTERS)[number]
    )
  ) {
    return { ok: false, error: 'Choose a valid check-in filter' };
  }

  if (raw.mode === 'individual' && individualIds.length === 0) {
    return { ok: false, error: 'Choose at least one attendee' };
  }

  if (raw.mode === 'saved_segment') {
    if (!savedSegmentId) {
      return { ok: false, error: 'Choose a saved segment' };
    }
    return {
      ok: true,
      value: {
        mode: 'saved_segment',
        ticketTypeIds: [],
        statuses: [],
        checkedIn: 'all',
        individualIds: [],
        savedSegmentId,
      },
    };
  }

  return {
    ok: true,
    value: {
      mode: raw.mode,
      ticketTypeIds: raw.mode === 'segment' ? ticketTypeIds : [],
      statuses: (raw.mode === 'segment'
        ? statuses
        : []) as RegistrationStatus[],
      checkedIn:
        raw.mode === 'segment' ? (checkedIn as CheckedInFilter) : 'all',
      individualIds: raw.mode === 'individual' ? individualIds : [],
      savedSegmentId: null,
    },
  };
}

export function validateAudienceOwnership(
  audience: AudienceSelector,
  eventTicketTypeIds: Iterable<string>,
  eventRegistrationIds: Iterable<string>,
  eventSavedSegmentIds: Iterable<string> = []
): string | null {
  const ownedTicketTypes = new Set(eventTicketTypeIds);
  const ownedRegistrations = new Set(eventRegistrationIds);
  const ownedSegments = new Set(eventSavedSegmentIds);

  if (audience.ticketTypeIds.some((id) => !ownedTicketTypes.has(id))) {
    return 'One or more ticket classes do not belong to this event';
  }
  if (audience.individualIds.some((id) => !ownedRegistrations.has(id))) {
    return 'One or more attendees do not belong to this event';
  }
  if (
    audience.mode === 'saved_segment' &&
    audience.savedSegmentId &&
    !ownedSegments.has(audience.savedSegmentId)
  ) {
    return 'The selected saved segment does not belong to this event';
  }
  return null;
}

/**
 * Ad-hoc class/status/check-in or individual ID audience where.
 * Saved-segment audiences must use compileSegmentFilter via
 * buildSavedSegmentAudienceWhere (messaging resolveRecipients).
 */
export function buildRegistrationWhere(
  eventId: string,
  audience: AudienceSelector
): Prisma.RegistrationWhereInput {
  const where: Prisma.RegistrationWhereInput = { eventId };

  if (audience.mode === 'individual') {
    where.id = { in: audience.individualIds };
    where.status = { in: [...MESSAGEABLE_STATUSES] };
    return where;
  }

  if (audience.mode === 'saved_segment') {
    // Fail closed if a caller forgets the compiler path.
    where.id = { in: [] };
    where.status = { in: [...MESSAGEABLE_STATUSES] };
    return where;
  }

  where.status = audience.statuses.length
    ? { in: audience.statuses }
    : { in: [...MESSAGEABLE_STATUSES] };

  if (audience.ticketTypeIds.length) {
    where.ticketTypeId = { in: audience.ticketTypeIds };
  }
  if (audience.checkedIn === 'checked_in') {
    where.checkInAt = { not: null };
  } else if (audience.checkedIn === 'not_checked_in') {
    where.checkInAt = null;
  }
  return where;
}

/**
 * Intersect a #423-compiled segment filter with event scope + messageable
 * status allowlist. `compiled` must come from compileSegmentFilter only —
 * never rebuild the definition with ad-hoc ticket/status filters here.
 */
export function buildSavedSegmentAudienceWhere(
  eventId: string,
  compiled: Prisma.RegistrationWhereInput
): Prisma.RegistrationWhereInput {
  return {
    AND: [
      { eventId },
      compiled,
      { status: { in: [...MESSAGEABLE_STATUSES] } },
    ],
  };
}

export function buildAudienceLabel(
  audience: AudienceSelector,
  ticketTypeNames: ReadonlyMap<string, string>,
  recipientCount: number,
  savedSegmentName?: string | null
): string {
  if (audience.mode === 'individual') {
    return `Individual selection (${recipientCount})`;
  }

  if (audience.mode === 'saved_segment') {
    const name = savedSegmentName?.trim() || 'Saved segment';
    return `Segment: ${name} (${recipientCount})`;
  }

  const parts = [
    audience.ticketTypeIds.length
      ? audience.ticketTypeIds
          .map((id) => ticketTypeNames.get(id))
          .filter((name): name is string => Boolean(name))
          .join(', ')
      : 'All classes',
  ];
  if (audience.statuses.length) parts.push(audience.statuses.join('/'));
  if (audience.checkedIn === 'checked_in') parts.push('checked in');
  if (audience.checkedIn === 'not_checked_in') parts.push('not checked in');
  return parts.join(' · ');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function toEmailHtml(body: string): string {
  const inner = escapeHtml(body).replace(/\n/g, '<br />');
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:600px;margin:0 auto;padding:8px">${inner}</div>`;
}

export function toSmsText(body: string): string {
  return body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function formatSmsMessage(senderName: string, body: string): string {
  const sender = senderName
    .replace(/[\r\n<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Conference OS';
  return `${sender}: ${body.trim()}\nReply STOP to unsubscribe.`;
}

export function safeEmailFromName(value: string): string {
  return value
    .replace(/[\r\n<>"\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export interface DeliveryOutcome {
  channel: 'EMAIL' | 'SMS';
  success: boolean;
}

export function summarizeDeliveryOutcomes(outcomes: DeliveryOutcome[]) {
  const emailSent = outcomes.filter(
    (outcome) => outcome.channel === 'EMAIL' && outcome.success
  ).length;
  const smsSent = outcomes.filter(
    (outcome) => outcome.channel === 'SMS' && outcome.success
  ).length;
  const failed = outcomes.filter((outcome) => !outcome.success).length;
  const sent = emailSent + smsSent;

  return {
    emailSent,
    smsSent,
    failed,
    status: sent === 0 ? 'FAILED' : failed > 0 ? 'PARTIAL' : 'SENT',
  } as const;
}
