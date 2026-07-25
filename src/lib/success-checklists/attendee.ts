/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { isProfileCompleteEnough } from '@/lib/karma';
import {
  finalizeChecklist,
  hasTimestamp,
  type SuccessChecklist,
  type SuccessChecklistItem,
} from './types';

export type AttendeeSuccessInput = {
  eventSlug: string;
  registrationId?: string | null;
  profile: {
    bio?: string | null;
    workplace?: string | null;
    jobTitle?: string | null;
    city?: string | null;
    state?: string | null;
  };
  registration: {
    /** RegistrationStatus string from Prisma. */
    status: string;
    emailVerifiedAt: Date | string | null;
    phoneVerifiedAt: Date | string | null;
    phone: string | null;
    smsConsent?: boolean | null;
    checkInAt?: Date | string | null;
  };
  activeSessionSignupCount: number;
  hasCapacityLimitedSessions: boolean;
  /**
   * Directory feature flag for the event. When false, join_directory is omitted.
   */
  directoryEnabled: boolean;
  /** When directory is enabled: DirectoryProfile.visible for this registration. */
  directoryVisible?: boolean | null;
  /**
   * Alert prefs rule (document once): done when either
   * (a) a CommPreference exists with category=event_updates, channel=email, optedIn=true, or
   * (b) registration.smsConsent === true.
   * Pick one clear OR of the two signals so email-only and SMS-consent attendees both count.
   */
  hasEventUpdatesEmailOptIn: boolean;
  /** True when an EventReview exists for this registration or clerkUserId+eventId. */
  hasEventReview: boolean;
};

const TICKET_OK = new Set(['CONFIRMED', 'CHECKED_IN']);

function basePath(eventSlug: string): string {
  return `/events/${eventSlug}`;
}

function confirmationHref(
  eventSlug: string,
  registrationId?: string | null
): string {
  const base = `${basePath(eventSlug)}/confirmation`;
  if (registrationId) {
    return `${base}?registrationId=${encodeURIComponent(registrationId)}`;
  }
  return `${base}?registrationId=self`;
}

/**
 * Build the attendee success checklist from registration, profile, directory,
 * prefs, and review state. Supersets #53 onboarding signals with during/after.
 */
export function buildAttendeeSuccessChecklist(
  input: AttendeeSuccessInput
): SuccessChecklist {
  const base = basePath(input.eventSlug);
  const confirmHref = confirmationHref(
    input.eventSlug,
    input.registrationId
  );
  const items: SuccessChecklistItem[] = [];

  const hasTicket = TICKET_OK.has(input.registration.status);
  items.push({
    id: 'has_ticket',
    title: 'Confirm your ticket',
    description: hasTicket
      ? 'Your registration is confirmed. Keep your pass handy for check-in.'
      : 'Complete registration so you have a confirmed ticket for the event.',
    href: confirmHref,
    phase: 'before',
    done: hasTicket,
    optional: false,
  });

  items.push({
    id: 'complete_profile',
    title: 'Complete your profile',
    description:
      'Add a short bio plus workplace, title, or location so organizers and peers know who you are.',
    href: '/profile',
    phase: 'before',
    done: isProfileCompleteEnough(input.profile),
    optional: false,
  });

  items.push({
    id: 'verify_email',
    title: 'Verify your email',
    description:
      'Confirm the address on your ticket so you receive schedule updates and day-of logistics.',
    href: confirmHref,
    phase: 'before',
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
      href: confirmHref,
      phase: 'before',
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
      href: agendaDone ? `${base}/me/agenda` : `${base}/schedule`,
      phase: 'before',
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
      phase: 'before',
      done: false,
      optional: true,
    });
  }

  if (input.directoryEnabled) {
    items.push({
      id: 'join_directory',
      title: 'Join the attendee directory',
      description:
        'Make your profile visible so other attendees can find and message you.',
      href: `${base}/me/directory`,
      phase: 'before',
      done: input.directoryVisible === true,
      optional: false,
    });
  }

  // Alert prefs: email event_updates opt-in OR registration SMS consent.
  const alertDone =
    input.hasEventUpdatesEmailOptIn ||
    input.registration.smsConsent === true;
  items.push({
    id: 'alert_prefs',
    title: 'Set alert preferences',
    description: alertDone
      ? 'You are opted in for event updates (email and/or SMS).'
      : 'Opt in to event updates by email, or enable SMS consent on your registration, so you do not miss day-of changes.',
    href: `${base}/privacy`,
    phase: 'before',
    done: alertDone,
    optional: false,
  });

  items.push({
    id: 'check_in',
    title: 'Check in at the event',
    description: hasTimestamp(input.registration.checkInAt)
      ? 'You are checked in. Enjoy the event.'
      : 'Arrive and check in with staff or self-serve QR so your badge is active.',
    href: confirmHref,
    phase: 'during',
    done: hasTimestamp(input.registration.checkInAt),
    optional: false,
  });

  items.push({
    id: 'submit_event_review',
    title: 'Leave an event review',
    description: input.hasEventReview
      ? 'Thanks for sharing your feedback.'
      : 'Rate the conference after it ends so organizers can improve the next one.',
    href: `${base}/review`,
    phase: 'after',
    done: input.hasEventReview,
    optional: false,
  });

  return finalizeChecklist('attendee', items);
}
