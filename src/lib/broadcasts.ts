/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Prisma, RegistrationStatus } from '@prisma/client';

export const BROADCAST_CHANNELS = ['EMAIL', 'SMS', 'BOTH'] as const;
export type BroadcastChannel = (typeof BROADCAST_CHANNELS)[number];

const CHECKED_IN_FILTERS = [
  'all',
  'checked_in',
  'not_checked_in',
] as const;
export type CheckedInFilter = (typeof CHECKED_IN_FILTERS)[number];

/** Recipient-group kinds beyond ticket-type / status / check-in (#178). */
export const AUDIENCE_GROUP_KINDS = [
  'attendees',
  'sponsors',
  'volunteers',
] as const;
export type AudienceGroupKind = (typeof AUDIENCE_GROUP_KINDS)[number];

export const MESSAGEABLE_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'CHECKED_IN',
] as const satisfies readonly RegistrationStatus[];

/**
 * VolunteerSignup statuses that may receive organizer broadcasts.
 * CANCELLED is never messageable. Matches ACTIVE_SIGNUP_STATUSES (#29).
 */
export const MESSAGEABLE_VOLUNTEER_STATUSES = [
  'SIGNED_UP',
  'CONFIRMED',
] as const;

export type MessageableVolunteerStatus =
  (typeof MESSAGEABLE_VOLUNTEER_STATUSES)[number];

export const MAX_BROADCAST_RECIPIENTS = 1_000;
const MAX_SELECTOR_IDS = 1_000;

export type AudienceMode = 'segment' | 'individual' | 'saved_segment';

export interface AudienceSelector {
  mode: AudienceMode;
  /**
   * Which recipient sources to include for segment mode (#178).
   * Individual and saved_segment modes are attendee-only.
   * Omitted on parse defaults to `['attendees']` for backward compatibility.
   */
  groups: AudienceGroupKind[];
  ticketTypeIds: string[];
  statuses: RegistrationStatus[];
  checkedIn: CheckedInFilter;
  individualIds: string[];
  /** Event-owned SavedSegment id when mode is saved_segment (#472). */
  savedSegmentId: string | null;
  /** Optional EventSponsor tier filter when groups includes sponsors. Empty = all. */
  sponsorTierIds: string[];
  /**
   * Optional VolunteerSignup status filter when groups includes volunteers.
   * Empty = all messageable (SIGNED_UP + CONFIRMED).
   */
  volunteerStatuses: MessageableVolunteerStatus[];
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

function isAudienceGroupKind(value: string): value is AudienceGroupKind {
  return (AUDIENCE_GROUP_KINDS as readonly string[]).includes(value);
}

function isMessageableVolunteerStatus(
  value: string
): value is MessageableVolunteerStatus {
  return (MESSAGEABLE_VOLUNTEER_STATUSES as readonly string[]).includes(value);
}

export function audienceIncludes(
  audience: AudienceSelector,
  kind: AudienceGroupKind
): boolean {
  return audience.groups.includes(kind);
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
  const sponsorTierIds = uniqueStrings(raw.sponsorTierIds);
  const volunteerStatusRaw = uniqueStrings(raw.volunteerStatuses);
  if (
    !ticketTypeIds ||
    !statuses ||
    !individualIds ||
    !sponsorTierIds ||
    !volunteerStatusRaw ||
    savedSegmentId === undefined
  ) {
    return { ok: false, error: 'Audience filters must be lists of IDs or statuses' };
  }
  if (
    ticketTypeIds.length > MAX_SELECTOR_IDS ||
    individualIds.length > MAX_SELECTOR_IDS ||
    sponsorTierIds.length > MAX_SELECTOR_IDS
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
  if (volunteerStatusRaw.some((status) => !isMessageableVolunteerStatus(status))) {
    return {
      ok: false,
      error: 'Audience contains an invalid volunteer status',
    };
  }

  const checkedIn = raw.checkedIn ?? 'all';
  if (
    !CHECKED_IN_FILTERS.includes(
      checkedIn as (typeof CHECKED_IN_FILTERS)[number]
    )
  ) {
    return { ok: false, error: 'Choose a valid check-in filter' };
  }

  // groups omitted → attendees only (backward compatible). Explicit empty → error.
  let groups: AudienceGroupKind[];
  if (raw.groups === undefined) {
    groups = ['attendees'];
  } else {
    const parsedGroups = uniqueStrings(raw.groups);
    if (!parsedGroups) {
      return { ok: false, error: 'Audience filters must be lists of IDs or statuses' };
    }
    if (parsedGroups.some((g) => !isAudienceGroupKind(g))) {
      return { ok: false, error: 'Audience contains an invalid recipient group' };
    }
    if (parsedGroups.length === 0) {
      return { ok: false, error: 'Choose at least one recipient group' };
    }
    groups = parsedGroups as AudienceGroupKind[];
  }

  // Individual mode is attendee-only (explicit registration IDs).
  if (raw.mode === 'individual') {
    if (individualIds.length === 0) {
      return { ok: false, error: 'Choose at least one attendee' };
    }
    return {
      ok: true,
      value: {
        mode: 'individual',
        groups: ['attendees'],
        ticketTypeIds: [],
        statuses: [],
        checkedIn: 'all',
        individualIds,
        savedSegmentId: null,
        sponsorTierIds: [],
        volunteerStatuses: [],
      },
    };
  }

  // Saved segments are registration compilers (#472) — attendee-only.
  if (raw.mode === 'saved_segment') {
    if (!savedSegmentId) {
      return { ok: false, error: 'Choose a saved segment' };
    }
    return {
      ok: true,
      value: {
        mode: 'saved_segment',
        groups: ['attendees'],
        ticketTypeIds: [],
        statuses: [],
        checkedIn: 'all',
        individualIds: [],
        savedSegmentId,
        sponsorTierIds: [],
        volunteerStatuses: [],
      },
    };
  }

  // Segment mode: multi-source groups (attendees / sponsors / volunteers).
  return {
    ok: true,
    value: {
      mode: 'segment',
      groups,
      ticketTypeIds: groups.includes('attendees') ? ticketTypeIds : [],
      statuses: (groups.includes('attendees')
        ? statuses
        : []) as RegistrationStatus[],
      checkedIn: groups.includes('attendees')
        ? (checkedIn as CheckedInFilter)
        : 'all',
      individualIds: [],
      savedSegmentId: null,
      sponsorTierIds: groups.includes('sponsors') ? sponsorTierIds : [],
      volunteerStatuses: (groups.includes('volunteers')
        ? volunteerStatusRaw
        : []) as MessageableVolunteerStatus[],
    },
  };
}

export function validateAudienceOwnership(
  audience: AudienceSelector,
  eventTicketTypeIds: Iterable<string>,
  eventRegistrationIds: Iterable<string>,
  eventSavedSegmentIds: Iterable<string> = [],
  eventSponsorTierIds: Iterable<string> = []
): string | null {
  const ownedTicketTypes = new Set(eventTicketTypeIds);
  const ownedRegistrations = new Set(eventRegistrationIds);
  const ownedSegments = new Set(eventSavedSegmentIds);
  const ownedTiers = new Set(eventSponsorTierIds);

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
  if (audience.sponsorTierIds.some((id) => !ownedTiers.has(id))) {
    return 'One or more sponsor tiers do not belong to this event';
  }
  return null;
}

/**
 * Ad-hoc class/status/check-in or individual ID audience where.
 * Saved-segment audiences must use compileSegmentFilter via
 * buildSavedSegmentAudienceWhere (messaging resolveRecipients).
 * Non-attendee-only segment audiences should not call this for resolution;
 * when called without attendees it fail-closes to an empty id set.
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

  // Segment without attendees: no registration rows.
  if (!audienceIncludes(audience, 'attendees')) {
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

/**
 * EventSponsor where for sponsor-contact audiences (#178).
 * Always scoped to eventId; optional tier filter.
 */
export function buildEventSponsorWhere(
  eventId: string,
  audience: AudienceSelector
): Prisma.EventSponsorWhereInput {
  const where: Prisma.EventSponsorWhereInput = { eventId };
  if (audience.sponsorTierIds.length) {
    where.tierId = { in: audience.sponsorTierIds };
  }
  // Require a usable contact email on the linked Sponsor (embedded or primary).
  where.sponsor = {
    OR: [
      { contactEmail: { not: "" } },
      { contacts: { some: { isPrimary: true } } },
    ],
  };
  return where;
}

/**
 * VolunteerSignup where for volunteer audiences (#178 / #29).
 * Always scoped to eventId; excludes CANCELLED unless explicitly impossible
 * (messageable allowlist only). Empty volunteerStatuses ⇒ all messageable.
 */
export function buildVolunteerSignupWhere(
  eventId: string,
  audience: AudienceSelector
): Prisma.VolunteerSignupWhereInput {
  const statuses =
    audience.volunteerStatuses.length > 0
      ? audience.volunteerStatuses
      : [...MESSAGEABLE_VOLUNTEER_STATUSES];
  return {
    eventId,
    status: { in: [...statuses] },
    email: { not: '' },
  };
}

export function buildAudienceLabel(
  audience: AudienceSelector,
  ticketTypeNames: ReadonlyMap<string, string>,
  recipientCount: number,
  savedSegmentName?: string | null,
  sponsorTierNames: ReadonlyMap<string, string> = new Map()
): string {
  if (audience.mode === 'individual') {
    return `Individual selection (${recipientCount})`;
  }

  if (audience.mode === 'saved_segment') {
    const name = savedSegmentName?.trim() || 'Saved segment';
    return `Segment: ${name} (${recipientCount})`;
  }

  const groupParts: string[] = [];

  if (audienceIncludes(audience, 'attendees')) {
    const attendeeBits = [
      audience.ticketTypeIds.length
        ? audience.ticketTypeIds
            .map((id) => ticketTypeNames.get(id))
            .filter((name): name is string => Boolean(name))
            .join(', ')
        : 'All classes',
    ];
    if (audience.statuses.length) attendeeBits.push(audience.statuses.join('/'));
    if (audience.checkedIn === 'checked_in') attendeeBits.push('checked in');
    if (audience.checkedIn === 'not_checked_in')
      attendeeBits.push('not checked in');
    groupParts.push(`Attendees: ${attendeeBits.join(' · ')}`);
  }

  if (audienceIncludes(audience, 'sponsors')) {
    const tierLabel = audience.sponsorTierIds.length
      ? audience.sponsorTierIds
          .map((id) => sponsorTierNames.get(id))
          .filter((name): name is string => Boolean(name))
          .join(', ')
      : 'all tiers';
    groupParts.push(`Sponsors (${tierLabel})`);
  }

  if (audienceIncludes(audience, 'volunteers')) {
    const statusLabel = audience.volunteerStatuses.length
      ? audience.volunteerStatuses.join('/')
      : 'active';
    groupParts.push(`Volunteers (${statusLabel})`);
  }

  if (groupParts.length === 0) {
    return `Audience (${recipientCount})`;
  }
  // Single attendee-only group: keep the classic compact label for continuity.
  if (
    groupParts.length === 1 &&
    audienceIncludes(audience, 'attendees') &&
    audience.groups.length === 1
  ) {
    const classic = groupParts[0]!.replace(/^Attendees: /, '');
    return classic;
  }
  return groupParts.join(' + ');
}

/**
 * Deduplicate mixed-audience recipients by normalized email.
 * Prefer attendee rows (have registrationId / smsConsent) when emails collide.
 */
export function dedupeRecipientsByEmail<
  T extends { email: string; source: 'attendee' | 'sponsor' | 'volunteer' },
>(recipients: T[]): T[] {
  const rank = { attendee: 0, sponsor: 1, volunteer: 2 } as const;
  const byEmail = new Map<string, T>();
  for (const recipient of recipients) {
    const key = recipient.email.trim().toLowerCase();
    if (!key) continue;
    const existing = byEmail.get(key);
    if (!existing || rank[recipient.source] < rank[existing.source]) {
      byEmail.set(key, recipient);
    }
  }
  return [...byEmail.values()];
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
