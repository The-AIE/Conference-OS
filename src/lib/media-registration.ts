/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure validation + status-lifecycle helpers for #791 media credential
 * applications. Mirrors the scholarship form boundary (zod schema shared by
 * client form and server action) without inventory/affiliate concerns.
 */

import { z } from 'zod';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';

/** Lifecycle states for MediaRegistration.status (see prisma enum). */
export const MEDIA_REGISTRATION_STATUSES = [
  'SUBMITTED',
  'APPROVED',
  'DENIED',
] as const;

export type MediaRegistrationStatus = (typeof MEDIA_REGISTRATION_STATUSES)[number];

/**
 * Allowed transitions. Terminal states (APPROVED, DENIED) cannot move
 * further; conversion to a comped Registration happens on APPROVED (#792).
 */
const ALLOWED_TRANSITIONS: Record<
  MediaRegistrationStatus,
  readonly MediaRegistrationStatus[]
> = {
  SUBMITTED: ['APPROVED', 'DENIED'],
  APPROVED: [],
  DENIED: [],
};

export function isMediaRegistrationStatus(
  value: unknown
): value is MediaRegistrationStatus {
  return (
    typeof value === 'string' &&
    (MEDIA_REGISTRATION_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Whether `from` may transition to `to`. Same-status is never a transition.
 */
export function canTransitionMediaRegistrationStatus(
  from: MediaRegistrationStatus,
  to: MediaRegistrationStatus
): boolean {
  if (from === to) return false;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export type MediaStatusTransitionResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Validate a status change. Pure — no DB. Server actions call this before
 * writing so concurrent re-clicks fail with a clear message.
 */
export function assertMediaRegistrationStatusTransition(
  from: MediaRegistrationStatus,
  to: MediaRegistrationStatus
): MediaStatusTransitionResult {
  if (!isMediaRegistrationStatus(from) || !isMediaRegistrationStatus(to)) {
    return { ok: false, error: 'Invalid media registration status' };
  }
  if (!canTransitionMediaRegistrationStatus(from, to)) {
    if (from === 'APPROVED' || from === 'DENIED') {
      return {
        ok: false,
        error: `Application is already ${from.toLowerCase()}`,
      };
    }
    return {
      ok: false,
      error: `Cannot change status from ${from} to ${to}`,
    };
  }
  return { ok: true };
}

const trimmedRequired = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `${label} must be at least ${min} characters`)
    .max(max, `${label} must be at most ${max} characters`);

/**
 * Public media application form schema (client + server).
 * Honeypot `website` is stripped before any DB write.
 */
export const mediaRegistrationFormSchema = z.object({
  firstName: trimmedRequired('First name', 2, 100),
  lastName: trimmedRequired('Last name', 2, 100),
  email: z
    .string()
    .trim()
    .email('Please enter a valid email address')
    .max(320, 'Email is too long'),
  outlet: trimmedRequired('Outlet', 2, 200),
  roleTitle: trimmedRequired('Role / title', 2, 200),
  portfolioUrl: httpUrlOrEmptySchema('Portfolio or masthead URL'),
  coverageIntent: z
    .string()
    .trim()
    .min(20, 'Please describe what you intend to cover (at least 20 characters)')
    .max(2000, 'Please keep coverage plans under 2000 characters'),
  datesAttending: trimmedRequired('Dates attending', 2, 500),
  /**
   * #1248 optional media-partner EventSponsor id for a sponsored
   * press-credential slot. Empty/omitted = independent #791 flow.
   */
  sponsoringEventSponsorId: z
    .string()
    .trim()
    .max(64)
    .optional()
    .or(z.literal('')),
  /** Honeypot — bots fill this; humans never see it. */
  website: z.string().optional(),
});

export type MediaRegistrationFormData = z.infer<typeof mediaRegistrationFormSchema>;

/** Decision payload for organizer approve/deny. */
export const mediaRegistrationDecisionSchema = z.object({
  status: z.enum(['APPROVED', 'DENIED']),
  reviewNotes: z
    .string()
    .trim()
    .max(2000, 'Review notes must be at most 2000 characters')
    .optional()
    .nullable(),
});

export type MediaRegistrationDecision = z.infer<
  typeof mediaRegistrationDecisionSchema
>;

/**
 * #792: the ticket type a media approval draws from must be a $0, comped
 * type belonging to the same event. Revenue reports exclude by
 * `TicketType.isComped` (not a per-registration flag), so approving against
 * a paid type would silently count as revenue.
 */
export function assertEligibleMediaTicketType(
  ticket: {
    eventId: string;
    isComped: boolean;
    price: number;
  } | null,
  eventId: string
): { ok: true } | { ok: false; error: string } {
  if (!ticket || ticket.eventId !== eventId) {
    return {
      ok: false,
      error: 'Selected ticket type is invalid for this event',
    };
  }
  if (!ticket.isComped || ticket.price !== 0) {
    return {
      ok: false,
      error:
        'Media approvals require a $0, comped ticket type. Pick a media ticket type with isComped and price 0.',
    };
  }
  return { ok: true };
}
