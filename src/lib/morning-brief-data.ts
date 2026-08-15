/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Prisma-backed morning brief assembly (#68 / B27).
 *
 * Loads existing domain rows and feeds pure builders in morning-brief.ts.
 * No schema changes.
 */

import { prisma } from '@/lib/db';
import {
  buildAttendeeBrief,
  buildOrganizerBrief,
  buildReviewerBrief,
  buildSpeakerBrief,
  buildSponsorBrief,
  buildVendorBrief,
  buildVolunteerBrief,
  isEventDayForBrief,
  localDayKey,
  localDayLabel,
  localDayUtcBounds,
  pickPrimaryRole,
  type BriefSessionLine,
  type MorningBrief,
  type MorningBriefRecipientData,
  type MorningBriefRole,
} from '@/lib/morning-brief';
import { ACTIVE_SESSION_SIGNUP_STATUSES } from '@/lib/session-signups';
import { sponsorForUser } from '@/lib/services/sponsorship';
import { resolvePrimaryContact } from '@/lib/org-partner-contacts-core';

export type EventBriefContext = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  /** Date or ISO string (Inngest step JSON rehydrates as string). */
  startDate: Date | string;
  endDate: Date | string;
  status: string;
  cfpCloseDate: Date | string | null;
};

/** Events that are live today (local day within start..end) and published-ish. */
export async function listEventsForMorningBrief(
  now: Date = new Date()
): Promise<EventBriefContext[]> {
  // Wide UTC window so we don't miss timezone edges; filter precisely below.
  const padMs = 36 * 60 * 60_000;
  const windowStart = new Date(now.getTime() - padMs);
  const windowEnd = new Date(now.getTime() + padMs);

  const events = await prisma.event.findMany({
    where: {
      status: 'PUBLISHED',
      startDate: { lte: windowEnd },
      endDate: { gte: windowStart },
    },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      startDate: true,
      endDate: true,
      status: true,
      cfpCloseDate: true,
    },
    take: 50,
  });

  return events.filter((e) =>
    isEventDayForBrief(now, e.startDate, e.endDate, e.timezone || 'UTC')
  );
}

function toSessionLine(s: {
  title: string;
  startTime: Date;
  endTime: Date;
  room: { name: string } | null;
  note?: string | null;
}): BriefSessionLine {
  return {
    title: s.title,
    startTime: s.startTime.toISOString(),
    endTime: s.endTime.toISOString(),
    roomName: s.room?.name?.trim() || null,
    note: s.note ?? null,
  };
}

async function loadTodaySessions(
  eventId: string,
  timezone: string,
  dayKey: string,
  opts?: { onlyKeynotes?: boolean; sessionIds?: string[] }
) {
  const bounds = localDayUtcBounds(dayKey, timezone);
  if (!bounds) return [];

  return prisma.session.findMany({
    where: {
      eventId,
      isPublished: true,
      startTime: { gte: bounds.start, lt: bounds.end },
      ...(opts?.onlyKeynotes ? { sessionType: 'KEYNOTE' as const } : {}),
      ...(opts?.sessionIds ? { id: { in: opts.sessionIds } } : {}),
    },
    select: {
      id: true,
      title: true,
      startTime: true,
      endTime: true,
      sessionType: true,
      room: { select: { name: true } },
    },
    orderBy: { startTime: 'asc' },
    take: 40,
  });
}

/**
 * Resolve which roles apply for a person on an event (no exclusive pick).
 */
async function resolveRolesForPerson(input: {
  eventId: string;
  clerkUserId?: string | null;
  email: string;
  siteRole?: string | null;
}): Promise<MorningBriefRole[]> {
  const email = input.email.trim().toLowerCase();
  const roles: MorningBriefRole[] = [];

  if (input.siteRole === 'admin') {
    roles.push('organizer');
  }

  const [reviewer, cfp, sponsor, volunteer, vendor, registration] =
    await Promise.all([
      prisma.cfpReviewer.findFirst({
        where: {
          eventId: input.eventId,
          status: { not: 'REMOVED' },
          OR: [
            ...(input.clerkUserId
              ? [{ clerkUserId: input.clerkUserId }]
              : []),
            { email: { equals: email, mode: 'insensitive' as const } },
          ],
        },
        select: { id: true },
      }),
      prisma.cfpSubmission.findFirst({
        where: {
          eventId: input.eventId,
          status: { in: ['ACCEPTED', 'CONFIRMED'] },
          OR: [
            ...(input.clerkUserId
              ? [{ clerkUserId: input.clerkUserId }]
              : []),
            { email: { equals: email, mode: 'insensitive' as const } },
          ],
        },
        select: { id: true },
      }),
      input.clerkUserId || email
        ? sponsorForUser(input.clerkUserId || '', email)
        : Promise.resolve(null),
      prisma.volunteerSignup.findFirst({
        where: {
          eventId: input.eventId,
          status: { in: ['SIGNED_UP', 'CONFIRMED'] },
          OR: [
            ...(input.clerkUserId
              ? [{ clerkUserId: input.clerkUserId }]
              : []),
            { email: { equals: email, mode: 'insensitive' as const } },
          ],
        },
        select: { id: true },
      }),
      prisma.vendor.findFirst({
        where: {
          eventId: input.eventId,
          contactEmail: { equals: email, mode: 'insensitive' },
        },
        select: { id: true },
      }),
      prisma.registration.findFirst({
        where: {
          eventId: input.eventId,
          status: { in: ['CONFIRMED', 'CHECKED_IN'] },
          OR: [
            ...(input.clerkUserId
              ? [{ clerkUserId: input.clerkUserId }]
              : []),
            { email: { equals: email, mode: 'insensitive' as const } },
          ],
        },
        select: { id: true },
      }),
    ]);

  if (reviewer) roles.push('reviewer');
  if (cfp) roles.push('speaker');
  if (sponsor) {
    const es = await prisma.eventSponsor.findFirst({
      where: { eventId: input.eventId, sponsorId: sponsor.id },
      select: { id: true },
    });
    if (es) roles.push('sponsor');
  }
  if (volunteer) roles.push('volunteer');
  if (vendor) roles.push('vendor');
  if (registration) roles.push('attendee');

  // Site-level speaker/sponsor/reviewer without event rows still map if present.
  if (input.siteRole === 'speaker' && !roles.includes('speaker')) {
    roles.push('speaker');
  }
  if (input.siteRole === 'sponsor' && !roles.includes('sponsor')) {
    roles.push('sponsor');
  }
  if (input.siteRole === 'reviewer' && !roles.includes('reviewer')) {
    roles.push('reviewer');
  }

  return roles.length > 0 ? roles : ['attendee'];
}

async function assembleAttendee(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string; email: string; clerkUserId?: string | null }
): Promise<MorningBrief> {
  const signups = await prisma.sessionSignup.findMany({
    where: {
      eventId: event.id,
      status: { in: [...ACTIVE_SESSION_SIGNUP_STATUSES] },
      OR: [
        ...(person.clerkUserId ? [{ clerkUserId: person.clerkUserId }] : []),
        { email: { equals: person.email, mode: 'insensitive' as const } },
      ],
    },
    select: {
      status: true,
      session: {
        select: {
          id: true,
          title: true,
          startTime: true,
          endTime: true,
          isPublished: true,
          room: { select: { name: true } },
        },
      },
    },
    take: 50,
  });

  const bounds = localDayUtcBounds(dayKey, event.timezone);
  const todaySessions: BriefSessionLine[] = [];
  for (const row of signups) {
    if (!row.session.isPublished) continue;
    if (!bounds) continue;
    const t = row.session.startTime.getTime();
    if (t < bounds.start.getTime() || t >= bounds.end.getTime()) continue;
    todaySessions.push(
      toSessionLine({
        ...row.session,
        note: row.status === 'WAITLISTED' ? 'waitlisted' : null,
      })
    );
  }
  todaySessions.sort((a, b) => a.startTime.localeCompare(b.startTime));

  const agendaIds = new Set(
    signups.map((s) => s.session.id).filter(Boolean)
  );
  const keynotes = await loadTodaySessions(event.id, event.timezone, dayKey, {
    onlyKeynotes: true,
  });
  const highlights = keynotes
    .filter((k) => !agendaIds.has(k.id))
    .slice(0, 3)
    .map((k) => toSessionLine(k));

  return buildAttendeeBrief({
    recipientName: person.name,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    sessions: todaySessions,
    highlights,
  });
}

async function assembleSpeaker(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string; email: string; clerkUserId?: string | null }
): Promise<MorningBrief> {
  const submissions = await prisma.cfpSubmission.findMany({
    where: {
      eventId: event.id,
      status: { in: ['ACCEPTED', 'CONFIRMED'] },
      sessionId: { not: null },
      OR: [
        ...(person.clerkUserId ? [{ clerkUserId: person.clerkUserId }] : []),
        { email: { equals: person.email, mode: 'insensitive' as const } },
      ],
    },
    select: {
      avNeeds: true,
      session: {
        select: {
          id: true,
          title: true,
          startTime: true,
          endTime: true,
          isPublished: true,
          room: { select: { name: true } },
        },
      },
    },
    take: 20,
  });

  const bounds = localDayUtcBounds(dayKey, event.timezone);
  const sessions = submissions
    .map((sub) => {
      const s = sub.session;
      if (!s || !s.isPublished) return null;
      if (
        bounds &&
        (s.startTime.getTime() < bounds.start.getTime() ||
          s.startTime.getTime() >= bounds.end.getTime())
      ) {
        return null;
      }
      return {
        ...toSessionLine(s),
        avNeeds: sub.avNeeds,
      };
    })
    .filter((s): s is NonNullable<typeof s> => s != null)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

  return buildSpeakerBrief({
    recipientName: person.name,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    sessions,
  });
}

async function assembleSponsor(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string; email: string; clerkUserId?: string | null }
): Promise<MorningBrief | null> {
  const sponsor = await sponsorForUser(person.clerkUserId || '', person.email);
  if (!sponsor) return null;

  const es = await prisma.eventSponsor.findFirst({
    where: { eventId: event.id, sponsorId: sponsor.id },
    select: {
      id: true,
      boothNumber: true,
      boothLocation: true,
      benefitStatuses: {
        where: { completed: false },
        select: {
          benefit: { select: { name: true } },
        },
        take: 12,
      },
    },
  });
  if (!es) return null;

  return buildSponsorBrief({
    recipientName:
      person.name ||
      resolvePrimaryContact(sponsor.contacts, {
        name: sponsor.contactName,
        email: sponsor.contactEmail,
      }).name,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    companyName: sponsor.companyName,
    boothNumber: es.boothNumber,
    boothLocation: es.boothLocation,
    incompleteBenefits: es.benefitStatuses
      .map((b) => b.benefit?.name?.trim())
      .filter((n): n is string => Boolean(n)),
    eventSponsorId: es.id,
  });
}

async function assembleVolunteer(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string; email: string; clerkUserId?: string | null }
): Promise<MorningBrief> {
  const signups = await prisma.volunteerSignup.findMany({
    where: {
      eventId: event.id,
      status: { in: ['SIGNED_UP', 'CONFIRMED'] },
      OR: [
        ...(person.clerkUserId ? [{ clerkUserId: person.clerkUserId }] : []),
        { email: { equals: person.email, mode: 'insensitive' as const } },
      ],
    },
    select: {
      need: {
        select: {
          title: true,
          location: true,
          startTime: true,
          endTime: true,
        },
      },
    },
    take: 20,
  });

  const bounds = localDayUtcBounds(dayKey, event.timezone);
  const shifts = signups
    .map((s) => s.need)
    .filter((need) => {
      if (!need.startTime || !bounds) return true; // undated → include
      const t = need.startTime.getTime();
      return t >= bounds.start.getTime() && t < bounds.end.getTime();
    })
    .map((need) => ({
      title: need.title,
      location: need.location,
      startTime: need.startTime?.toISOString() ?? null,
      endTime: need.endTime?.toISOString() ?? null,
    }));

  return buildVolunteerBrief({
    recipientName: person.name,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    shifts,
  });
}

async function assembleVendor(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string; email: string }
): Promise<MorningBrief | null> {
  const vendor = await prisma.vendor.findFirst({
    where: {
      eventId: event.id,
      contactEmail: { equals: person.email, mode: 'insensitive' },
    },
    select: {
      name: true,
      contactPhone: true,
      notes: true,
      contactName: true,
    },
  });
  if (!vendor) return null;

  return buildVendorBrief({
    recipientName: person.name || vendor.contactName || 'there',
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    vendorName: vendor.name,
    contactPhone: vendor.contactPhone,
    notes: vendor.notes,
  });
}

async function assembleOrganizer(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string }
): Promise<MorningBrief> {
  const bounds = localDayUtcBounds(dayKey, event.timezone);

  const [registeredCount, checkedInCount, sessionCountToday, openBugs, drafts] =
    await Promise.all([
      prisma.registration.count({
        where: {
          eventId: event.id,
          status: { in: ['CONFIRMED', 'CHECKED_IN'] },
        },
      }),
      prisma.registration.count({
        where: {
          eventId: event.id,
          OR: [
            { status: 'CHECKED_IN' },
            { checkInAt: { not: null } },
          ],
        },
      }),
      bounds
        ? prisma.session.count({
            where: {
              eventId: event.id,
              isPublished: true,
              startTime: { gte: bounds.start, lt: bounds.end },
            },
          })
        : Promise.resolve(0),
      prisma.bugReport.count({
        where: {
          OR: [{ eventId: event.id }, { eventId: null }],
          status: { in: ['OPEN', 'TRIAGED'] },
        },
      }),
      prisma.broadcast.count({
        where: { eventId: event.id, status: 'DRAFT' },
      }),
    ]);

  return buildOrganizerBrief({
    recipientName: person.name,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    registeredCount,
    checkedInCount,
    sessionCountToday,
    openBugReportCount: openBugs,
    draftBroadcastCount: drafts,
  });
}

async function assembleReviewer(
  event: EventBriefContext,
  dayKey: string,
  dayLabel: string,
  person: { name: string; email: string; clerkUserId?: string | null }
): Promise<MorningBrief> {
  const [pendingCount, scoredByYou] = await Promise.all([
    prisma.cfpSubmission.count({
      where: {
        eventId: event.id,
        status: { in: ['SUBMITTED', 'UNDER_REVIEW'] },
      },
    }),
    person.clerkUserId
      ? prisma.cfpScore.count({
          where: {
            reviewerClerkId: person.clerkUserId,
            submission: { eventId: event.id },
          },
        })
      : Promise.resolve(0),
  ]);

  return buildReviewerBrief({
    recipientName: person.name,
    eventName: event.name,
    eventSlug: event.slug,
    eventId: event.id,
    timezone: event.timezone,
    dayKey,
    dayLabel,
    pendingCount,
    scoredByYou,
    cfpCloseDate: event.cfpCloseDate
      ? typeof event.cfpCloseDate === 'string'
        ? event.cfpCloseDate
        : event.cfpCloseDate.toISOString()
      : null,
  });
}

/**
 * Assemble a single role-aware morning brief for a person + event.
 */
export async function assembleMorningBrief(input: {
  event: EventBriefContext;
  email: string;
  name: string;
  clerkUserId?: string | null;
  siteRole?: string | null;
  /** Force a role; otherwise pickPrimaryRole(resolveRolesForPerson). */
  role?: MorningBriefRole;
  now?: Date;
}): Promise<MorningBrief | null> {
  const now = input.now ?? new Date();
  const tz = input.event.timezone || 'UTC';
  if (
    !isEventDayForBrief(
      now,
      input.event.startDate,
      input.event.endDate,
      tz
    )
  ) {
    return null;
  }

  const dayKey = localDayKey(now, tz);
  const dayLabel = localDayLabel(now, tz);
  const email = input.email.trim().toLowerCase();
  const person = {
    name: input.name,
    email,
    clerkUserId: input.clerkUserId ?? null,
  };

  const roles = input.role
    ? [input.role]
    : await resolveRolesForPerson({
        eventId: input.event.id,
        clerkUserId: person.clerkUserId,
        email,
        siteRole: input.siteRole,
      });
  const role = pickPrimaryRole(roles);

  switch (role) {
    case 'organizer':
      return assembleOrganizer(input.event, dayKey, dayLabel, person);
    case 'reviewer':
      return assembleReviewer(input.event, dayKey, dayLabel, person);
    case 'speaker':
      return assembleSpeaker(input.event, dayKey, dayLabel, person);
    case 'sponsor':
      return (
        (await assembleSponsor(input.event, dayKey, dayLabel, person)) ??
        (await assembleAttendee(input.event, dayKey, dayLabel, person))
      );
    case 'volunteer':
      return assembleVolunteer(input.event, dayKey, dayLabel, person);
    case 'vendor':
      return (
        (await assembleVendor(input.event, dayKey, dayLabel, person)) ??
        (await assembleAttendee(input.event, dayKey, dayLabel, person))
      );
    case 'attendee':
    default:
      return assembleAttendee(input.event, dayKey, dayLabel, person);
  }
}

/**
 * Collect fan-out recipients for an event morning brief send.
 * Dedupes by lowercased email; primary role wins when multi-role.
 */
export async function listMorningBriefRecipients(
  event: EventBriefContext,
  now: Date = new Date()
): Promise<MorningBriefRecipientData[]> {
  const dayKey = localDayKey(now, event.timezone || 'UTC');
  const byEmail = new Map<
    string,
    MorningBriefRecipientData & { roles: MorningBriefRole[] }
  >();

  const upsert = (
    emailRaw: string,
    partial: Omit<MorningBriefRecipientData, 'email' | 'dayKey'> & {
      role: MorningBriefRole;
    }
  ) => {
    const email = emailRaw.trim().toLowerCase();
    if (!email || !email.includes('@')) return;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, {
        ...partial,
        email,
        dayKey,
        roles: [partial.role],
      });
      return;
    }
    existing.roles.push(partial.role);
    if (!existing.phone && partial.phone) existing.phone = partial.phone;
    if (!existing.clerkUserId && partial.clerkUserId) {
      existing.clerkUserId = partial.clerkUserId;
    }
    if (partial.smsConsent) existing.smsConsent = true;
    if (partial.name?.trim() && existing.name === 'there') {
      existing.name = partial.name;
    }
    existing.role = pickPrimaryRole(existing.roles);
  };

  const [registrations, speakers, volunteers, vendors, sponsors, reviewers] =
    await Promise.all([
      prisma.registration.findMany({
        where: {
          eventId: event.id,
          status: { in: ['CONFIRMED', 'CHECKED_IN'] },
        },
        select: {
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
          smsConsent: true,
          clerkUserId: true,
        },
        take: 10_000,
      }),
      prisma.cfpSubmission.findMany({
        where: {
          eventId: event.id,
          status: { in: ['ACCEPTED', 'CONFIRMED'] },
        },
        select: {
          email: true,
          firstName: true,
          lastName: true,
          clerkUserId: true,
        },
        take: 500,
      }),
      prisma.volunteerSignup.findMany({
        where: {
          eventId: event.id,
          status: { in: ['SIGNED_UP', 'CONFIRMED'] },
        },
        select: {
          email: true,
          name: true,
          phone: true,
          clerkUserId: true,
        },
        take: 500,
      }),
      prisma.vendor.findMany({
        where: {
          eventId: event.id,
          contactEmail: { not: null },
        },
        select: {
          contactEmail: true,
          contactName: true,
          contactPhone: true,
          name: true,
        },
        take: 200,
      }),
      prisma.eventSponsor.findMany({
        where: { eventId: event.id },
        select: {
          sponsor: {
            select: {
              contactEmail: true,
              contactName: true,
              contactPhone: true,
              clerkUserId: true,
              contacts: {
                where: { isPrimary: true },
                take: 1,
                orderBy: { createdAt: 'asc' as const },
                select: { name: true, email: true, isPrimary: true },
              },
            },
          },
        },
        take: 300,
      }),
      prisma.cfpReviewer.findMany({
        where: {
          eventId: event.id,
          status: { not: 'REMOVED' },
        },
        select: {
          email: true,
          name: true,
          clerkUserId: true,
        },
        take: 100,
      }),
    ]);

  for (const r of registrations) {
    upsert(r.email, {
      eventId: event.id,
      eventSlug: event.slug,
      eventName: event.name,
      timezone: event.timezone,
      role: 'attendee',
      name: `${r.firstName} ${r.lastName}`.trim() || 'there',
      phone: r.phone,
      smsConsent: r.smsConsent,
      clerkUserId: r.clerkUserId,
    });
  }
  for (const s of speakers) {
    upsert(s.email, {
      eventId: event.id,
      eventSlug: event.slug,
      eventName: event.name,
      timezone: event.timezone,
      role: 'speaker',
      name: `${s.firstName} ${s.lastName}`.trim() || 'there',
      clerkUserId: s.clerkUserId,
    });
  }
  for (const v of volunteers) {
    upsert(v.email, {
      eventId: event.id,
      eventSlug: event.slug,
      eventName: event.name,
      timezone: event.timezone,
      role: 'volunteer',
      name: v.name || 'there',
      phone: v.phone,
      clerkUserId: v.clerkUserId,
    });
  }
  for (const v of vendors) {
    if (!v.contactEmail) continue;
    upsert(v.contactEmail, {
      eventId: event.id,
      eventSlug: event.slug,
      eventName: event.name,
      timezone: event.timezone,
      role: 'vendor',
      name: v.contactName || v.name || 'there',
      phone: v.contactPhone,
    });
  }
  for (const row of sponsors) {
    const s = row.sponsor;
    const primary = resolvePrimaryContact(s?.contacts, {
      name: s?.contactName,
      email: s?.contactEmail,
    });
    if (!primary.email) continue;
    upsert(primary.email, {
      eventId: event.id,
      eventSlug: event.slug,
      eventName: event.name,
      timezone: event.timezone,
      role: 'sponsor',
      name: primary.name || 'there',
      phone: s.contactPhone,
      clerkUserId: s.clerkUserId,
    });
  }
  for (const r of reviewers) {
    upsert(r.email, {
      eventId: event.id,
      eventSlug: event.slug,
      eventName: event.name,
      timezone: event.timezone,
      role: 'reviewer',
      name: r.name || 'there',
      clerkUserId: r.clerkUserId,
    });
  }

  return [...byEmail.values()].map(({ roles: _roles, ...rest }) => rest);
}

/**
 * In-app card path: load event by slug and assemble for the signed-in user.
 */
export async function loadMorningBriefForUser(input: {
  eventSlug: string;
  clerkUserId: string;
  email?: string | null;
  name?: string | null;
  siteRole?: string | null;
  now?: Date;
}): Promise<MorningBrief | null> {
  const event = await prisma.event.findUnique({
    where: { slug: input.eventSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      timezone: true,
      startDate: true,
      endDate: true,
      status: true,
      cfpCloseDate: true,
    },
  });
  if (!event) return null;

  const now = input.now ?? new Date();
  if (
    !isEventDayForBrief(
      now,
      event.startDate,
      event.endDate,
      event.timezone || 'UTC'
    )
  ) {
    return null;
  }

  let email = input.email?.trim().toLowerCase() || '';
  let name = input.name?.trim() || '';

  if (!email || !name) {
    const reg = await prisma.registration.findFirst({
      where: {
        eventId: event.id,
        clerkUserId: input.clerkUserId,
        status: { in: ['CONFIRMED', 'CHECKED_IN'] },
      },
      select: {
        email: true,
        firstName: true,
        lastName: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    if (reg) {
      email = email || reg.email;
      name = name || `${reg.firstName} ${reg.lastName}`.trim();
    }
  }

  if (!email) return null;

  return assembleMorningBrief({
    event,
    email,
    name: name || 'there',
    clerkUserId: input.clerkUserId,
    siteRole: input.siteRole,
    now,
  });
}
