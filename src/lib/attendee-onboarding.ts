/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Attendee post-registration onboarding checklist (#53).
 *
 * Pure derivation of checklist items from existing registration, profile,
 * session-signup, and event catalog state. No new tables or fields —
 * done/not-done is computed from real data the app already stores.
 */

import { isProfileCompleteEnough } from '@/lib/karma';
import { buildConfirmationUrl } from '@/lib/confirmation-token';

export type OnboardingItemId =
  | 'complete_profile'
  | 'verify_email'
  | 'verify_phone'
  | 'build_agenda'
  | 'explore_speakers'
  | 'explore_sponsors'
  | 'join_community';

export type OnboardingItem = {
  id: OnboardingItemId;
  title: string;
  description: string;
  href: string;
  /** True when existing data shows the step is complete. */
  done: boolean;
  /**
   * When true, the item is a discovery tip. It still shows done/not-done when
   * we can derive state, but it is excluded from the required progress meter.
   */
  optional: boolean;
};

export type OnboardingStateInput = {
  eventSlug: string;
  /** UserProfile fields used by {@link isProfileCompleteEnough}. */
  profile: {
    bio?: string | null;
    workplace?: string | null;
    jobTitle?: string | null;
    city?: string | null;
    state?: string | null;
  };
  registration: {
    emailVerifiedAt: Date | string | null;
    phoneVerifiedAt: Date | string | null;
    phone: string | null;
    /** SMS consent required for phone verification to be applicable (#290). */
    smsConsent?: boolean | null;
  };
  /**
   * Count of active session sign-ups (SIGNED_UP or WAITLISTED) for this
   * attendee on this event.
   */
  activeSessionSignupCount: number;
  /**
   * Whether the event has at least one capacity-limited session that
   * accepts sign-ups. When false, the agenda step becomes "browse schedule"
   * and is treated as optional (no reservation required).
   */
  hasCapacityLimitedSessions: boolean;
  speakerCount: number;
  sponsorCount: number;
  /**
   * Public community / meetup URL when the organizer or platform exposes one.
   * When null/empty, the join-community item is omitted.
   */
  communityUrl?: string | null;
};

export type OnboardingChecklist = {
  items: OnboardingItem[];
  /** Required (non-optional) items only. */
  requiredTotal: number;
  requiredDone: number;
  /** 0–100 integer over required items; 100 when none are required. */
  progressPercent: number;
  allRequiredDone: boolean;
};

function hasTimestamp(value: Date | string | null | undefined): boolean {
  if (value == null) return false;
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return String(value).trim().length > 0;
}

function basePath(eventSlug: string): string {
  return `/events/${eventSlug}`;
}

/**
 * Build the attendee onboarding checklist from existing domain state.
 * Order is intentional: verify contacts → profile → agenda → explore.
 */
export function buildOnboardingChecklist(
  input: OnboardingStateInput
): OnboardingChecklist {
  const base = basePath(input.eventSlug);
  const items: OnboardingItem[] = [];

  const profileDone = isProfileCompleteEnough(input.profile);
  items.push({
    id: 'complete_profile',
    title: 'Complete your profile',
    description:
      'Add a short bio plus workplace, title, or location so organizers and peers know who you are. Earns karma when complete.',
    href: '/profile',
    done: profileDone,
    optional: false,
  });

  items.push({
    id: 'verify_email',
    title: 'Verify your email',
    description:
      'Confirm the address on your ticket so you receive schedule updates and day-of logistics.',
    href: `${base}/confirmation?registrationId=self`,
    done: hasTimestamp(input.registration.emailVerifiedAt),
    optional: false,
  });

  const phone = input.registration.phone?.trim() ?? '';
  const phoneApplicable =
    phone.length > 0 && input.registration.smsConsent === true;
  if (phoneApplicable) {
    items.push({
      id: 'verify_phone',
      title: 'Verify your phone',
      description:
        'Confirm the number you opted in for SMS so event-day texts can reach you.',
      href: `${base}/confirmation?registrationId=self`,
      done: hasTimestamp(input.registration.phoneVerifiedAt),
      optional: false,
    });
  }

  if (input.hasCapacityLimitedSessions) {
    const agendaDone = input.activeSessionSignupCount > 0;
    items.push({
      id: 'build_agenda',
      title: 'Build your agenda',
      description: agendaDone
        ? 'You have sessions reserved. Open your personal agenda to see day, time, room, and speakers.'
        : 'Reserve a seat for a workshop or capacity-limited session on the schedule.',
      // #421: once reserved, deep-link to My Agenda; otherwise start on schedule.
      href: agendaDone ? `${base}/me/agenda` : `${base}/schedule`,
      done: agendaDone,
      optional: false,
    });
  } else {
    items.push({
      id: 'build_agenda',
      title: 'Browse the schedule',
      description:
        'Explore sessions and plan your day. No reservations are required for this event yet.',
      href: `${base}/schedule`,
      done: false,
      optional: true,
    });
  }

  if (input.speakerCount > 0) {
    items.push({
      id: 'explore_speakers',
      title: 'Explore speakers',
      description: 'Meet the lineup and find talks that match your interests.',
      href: `${base}/speakers`,
      // No first-party "visited speakers" flag without schema — discovery tip.
      done: false,
      optional: true,
    });
  }

  if (input.sponsorCount > 0) {
    items.push({
      id: 'explore_sponsors',
      title: 'Explore sponsors',
      description: 'See who is supporting the event and visit their booths.',
      href: `${base}/sponsors`,
      done: false,
      optional: true,
    });
  }

  const community = input.communityUrl?.trim() ?? '';
  if (community) {
    items.push({
      id: 'join_community',
      title: 'Join the community',
      description:
        'Connect with other attendees between events in the community space.',
      href: community,
      done: false,
      optional: true,
    });
  }

  const required = items.filter((i) => !i.optional);
  const requiredDone = required.filter((i) => i.done).length;
  const requiredTotal = required.length;
  const progressPercent =
    requiredTotal === 0
      ? 100
      : Math.round((requiredDone / requiredTotal) * 100);

  return {
    items,
    requiredTotal,
    requiredDone,
    progressPercent,
    allRequiredDone: requiredDone === requiredTotal,
  };
}

/**
 * Resolve verification / confirmation href for the signed-in attendee.
 * Uses the real registration id (never the "self" placeholder from pure
 * checklist building when ids are not yet known).
 */
export function resolveConfirmationHref(
  eventSlug: string,
  registrationId: string
): string {
  // Signed capability token — bare Registration.id must not unlock PII.
  return buildConfirmationUrl(eventSlug, registrationId);
}

/**
 * Patch checklist item hrefs that need a concrete registration id
 * (verify email/phone → confirmation page).
 */
export function withRegistrationHrefs(
  checklist: OnboardingChecklist,
  eventSlug: string,
  registrationId: string
): OnboardingChecklist {
  const confirmHref = resolveConfirmationHref(eventSlug, registrationId);
  return {
    ...checklist,
    items: checklist.items.map((item) => {
      if (item.id === 'verify_email' || item.id === 'verify_phone') {
        return { ...item, href: confirmHref };
      }
      return item;
    }),
  };
}

/** Ticket / registration summary shown as the onboarding "pass". */
export type OnboardingPassSummary = {
  eventName: string;
  eventSlug: string;
  attendeeName: string;
  email: string;
  ticketTypeName: string;
  registrationId: string;
  status: string;
  startDate: Date | string;
  endDate: Date | string;
  venueName: string | null;
  venueCity: string | null;
  venueState: string | null;
  qrCode: string;
  emailVerified: boolean;
  phoneVerified: boolean;
};

export function buildOnboardingPassSummary(input: {
  event: {
    name: string;
    slug: string;
    startDate: Date | string;
    endDate: Date | string;
    venue?: {
      name: string;
      city: string;
      state: string;
    } | null;
  };
  registration: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    status: string;
    qrCode: string;
    emailVerifiedAt: Date | string | null;
    phoneVerifiedAt: Date | string | null;
  };
  ticketTypeName: string;
}): OnboardingPassSummary {
  const r = input.registration;
  const e = input.event;
  return {
    eventName: e.name,
    eventSlug: e.slug,
    attendeeName: `${r.firstName} ${r.lastName}`.trim(),
    email: r.email,
    ticketTypeName: input.ticketTypeName,
    registrationId: r.id,
    status: r.status,
    startDate: e.startDate,
    endDate: e.endDate,
    venueName: e.venue?.name ?? null,
    venueCity: e.venue?.city ?? null,
    venueState: e.venue?.state ?? null,
    qrCode: r.qrCode,
    emailVerified: hasTimestamp(r.emailVerifiedAt),
    phoneVerified: hasTimestamp(r.phoneVerifiedAt),
  };
}
