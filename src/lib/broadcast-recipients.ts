/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 *
 * Server-side audience resolution for messaging (#450). Never ship the full
 * registration table to the client for filter/sort.
 */
import 'server-only';

import type { Prisma, RegistrationStatus } from '@prisma/client';
import {
  audienceIncludes,
  buildEventSponsorWhere,
  buildRegistrationWhere,
  buildVolunteerSignupWhere,
  type AudienceSelector,
  type CheckedInFilter,
} from '@/lib/broadcasts';
import { prisma } from '@/lib/db';
import {
  CURSOR_LIST_PAGE_SIZE,
  decodeKeysetCursor,
  encodeKeysetCursor,
  sliceCursorPage,
} from '@/lib/list-pagination';
import { normalizePhone } from '@/lib/twilio';

export interface TicketTypeCount {
  id: string;
  name: string;
  isVendor: boolean;
  isVirtual: boolean;
  roleKind: string | null;
  activeCount: number;
}

export interface BroadcastAttendeeRow {
  id: string;
  name: string;
  email: string;
  smsEligible: boolean;
  status: RegistrationStatus;
  checkedIn: boolean;
  ticketTypeId: string;
}

export interface AudienceCountResult {
  total: number;
  smsEligible: number;
}

const ACTIVE_STATUS: RegistrationStatus[] = [
  'PENDING',
  'CONFIRMED',
  'CHECKED_IN',
];

export async function listTicketTypesWithCounts(
  eventId: string
): Promise<TicketTypeCount[]> {
  const [ticketTypes, grouped] = await Promise.all([
    prisma.ticketType.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        isVendor: true,
        isVirtual: true,
        roleKind: true,
      },
    }),
    prisma.registration.groupBy({
      by: ['ticketTypeId'],
      where: {
        eventId,
        status: { in: ACTIVE_STATUS },
      },
      _count: { _all: true },
    }),
  ]);
  const countMap = new Map(
    grouped.map((row) => [row.ticketTypeId, row._count._all])
  );
  return ticketTypes.map((tt) => ({
    id: tt.id,
    name: tt.name,
    isVendor: tt.isVendor === true || tt.roleKind === 'VENDOR',
    isVirtual: tt.isVirtual === true,
    roleKind: tt.roleKind,
    activeCount: countMap.get(tt.id) ?? 0,
  }));
}

/**
 * Server-side audience counts for the composer preview (#450).
 * Multi-source segment audiences (#178) sum registration + sponsor + volunteer
 * counts. Email-overlap across sources is rare; the send path still dedupes
 * for real delivery. SMS-eligible is always registration-only (sponsors /
 * volunteers have no smsConsent).
 */
export async function countBroadcastAudience(
  eventId: string,
  audience: AudienceSelector
): Promise<AudienceCountResult> {
  // Individual + saved_segment are attendee-only (parseAudienceSelector forces it).
  if (audience.mode === 'individual' || audience.mode === 'saved_segment') {
    const where = buildRegistrationWhere(eventId, audience);
    // saved_segment callers should use buildSavedSegmentAudienceWhere instead;
    // this path fail-closes to empty via buildRegistrationWhere.
    const [total, smsEligible] = await Promise.all([
      prisma.registration.count({ where }),
      prisma.registration.count({
        where: {
          AND: [where, { smsConsent: true }, { phone: { not: null } }],
        },
      }),
    ]);
    return { total, smsEligible };
  }

  const wantsAttendees = audienceIncludes(audience, 'attendees');
  const wantsSponsors = audienceIncludes(audience, 'sponsors');
  const wantsVolunteers = audienceIncludes(audience, 'volunteers');

  let attendeeTotal = 0;
  let smsEligible = 0;
  if (wantsAttendees) {
    const where = buildRegistrationWhere(eventId, audience);
    const [total, sms] = await Promise.all([
      prisma.registration.count({ where }),
      prisma.registration.count({
        where: {
          AND: [where, { smsConsent: true }, { phone: { not: null } }],
        },
      }),
    ]);
    attendeeTotal = total;
    smsEligible = sms;
  }

  const [sponsorTotal, volunteerTotal] = await Promise.all([
    wantsSponsors
      ? prisma.eventSponsor.count({
          where: buildEventSponsorWhere(eventId, audience),
        })
      : Promise.resolve(0),
    wantsVolunteers
      ? prisma.volunteerSignup.count({
          where: buildVolunteerSignupWhere(eventId, audience),
        })
      : Promise.resolve(0),
  ]);

  return {
    total: attendeeTotal + sponsorTotal + volunteerTotal,
    smsEligible,
  };
}

export async function searchBroadcastAttendees(
  eventId: string,
  options: {
    search?: string;
    cursor?: string | null;
    pageSize?: number;
    statuses?: RegistrationStatus[];
    ticketTypeIds?: string[];
    checkedIn?: CheckedInFilter;
  } = {}
): Promise<{
  rows: BroadcastAttendeeRow[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
}> {
  const pageSize = Math.min(
    100,
    Math.max(1, options.pageSize ?? CURSOR_LIST_PAGE_SIZE)
  );
  const search = (options.search ?? '').trim().slice(0, 120);
  const decoded = decodeKeysetCursor(options.cursor ?? null);

  // Stable keyset on (createdAt DESC, id DESC) — search filter is independent.
  const andParts: Prisma.RegistrationWhereInput[] = [
    {
      eventId,
      status: options.statuses?.length
        ? { in: options.statuses }
        : { in: ACTIVE_STATUS },
      ...(options.ticketTypeIds?.length
        ? { ticketTypeId: { in: options.ticketTypeIds } }
        : {}),
      ...(options.checkedIn === 'checked_in'
        ? { checkInAt: { not: null } }
        : options.checkedIn === 'not_checked_in'
          ? { checkInAt: null }
          : {}),
    },
  ];
  if (search) {
    andParts.push({
      OR: [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ],
    });
  }
  if (decoded?.v) {
    const cursorDate = new Date(decoded.v);
    if (!Number.isNaN(cursorDate.getTime())) {
      andParts.push({
        OR: [
          { createdAt: { lt: cursorDate } },
          { createdAt: cursorDate, id: { lt: decoded.id } },
        ],
      });
    }
  }

  const rowsPlusOne = await prisma.registration.findMany({
    where: { AND: andParts },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: pageSize + 1,
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      smsConsent: true,
      status: true,
      checkInAt: true,
      ticketTypeId: true,
      createdAt: true,
    },
  });

  const sliced = sliceCursorPage(rowsPlusOne, pageSize, (row) =>
    encodeKeysetCursor({ v: row.createdAt.toISOString(), id: row.id })
  );

  return {
    rows: sliced.rows.map((r) => ({
      id: r.id,
      name: `${r.firstName} ${r.lastName}`.trim(),
      email: r.email,
      smsEligible: r.smsConsent === true && normalizePhone(r.phone) !== null,
      status: r.status,
      checkedIn: r.checkInAt != null,
      ticketTypeId: r.ticketTypeId,
    })),
    hasMore: sliced.hasMore,
    nextCursor: sliced.nextCursor,
    pageSize,
  };
}
