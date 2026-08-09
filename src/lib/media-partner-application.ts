/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure validation + status-lifecycle helpers for #1248 media partner
 * organization applications. Mirrors #791 media-registration boundary
 * (zod schema shared by client form and server action).
 */

import { z } from 'zod';
import { httpUrlOrEmptySchema, httpUrlSchema } from '@/lib/url-validation';

/** Lifecycle states for MediaPartnerApplication.status (see prisma enum). */
export const MEDIA_PARTNER_APPLICATION_STATUSES = [
  'SUBMITTED',
  'APPROVED',
  'DENIED',
] as const;

export type MediaPartnerApplicationStatus =
  (typeof MEDIA_PARTNER_APPLICATION_STATUSES)[number];

const ALLOWED_TRANSITIONS: Record<
  MediaPartnerApplicationStatus,
  readonly MediaPartnerApplicationStatus[]
> = {
  SUBMITTED: ['APPROVED', 'DENIED'],
  APPROVED: [],
  DENIED: [],
};

export function isMediaPartnerApplicationStatus(
  value: unknown
): value is MediaPartnerApplicationStatus {
  return (
    typeof value === 'string' &&
    (MEDIA_PARTNER_APPLICATION_STATUSES as readonly string[]).includes(value)
  );
}

export function canTransitionMediaPartnerApplicationStatus(
  from: MediaPartnerApplicationStatus,
  to: MediaPartnerApplicationStatus
): boolean {
  if (from === to) return false;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export type MediaPartnerStatusTransitionResult =
  | { ok: true }
  | { ok: false; error: string };

export function assertMediaPartnerApplicationStatusTransition(
  from: MediaPartnerApplicationStatus,
  to: MediaPartnerApplicationStatus
): MediaPartnerStatusTransitionResult {
  if (
    !isMediaPartnerApplicationStatus(from) ||
    !isMediaPartnerApplicationStatus(to)
  ) {
    return { ok: false, error: 'Invalid media partner application status' };
  }
  if (!canTransitionMediaPartnerApplicationStatus(from, to)) {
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

/**
 * Pure model of concurrent approve claims under an atomic status guard
 * (updateMany where status=SUBMITTED). Exactly one claim wins; later
 * attempts see the row already moved. Used by concurrency unit tests.
 */
export function simulateConcurrentApprovalClaims(input: {
  attempts: number;
}): {
  claimed: number;
  rejected: number;
  eventSponsorsMaterialized: number;
  results: Array<'claimed' | 'rejected'>;
} {
  let status: MediaPartnerApplicationStatus = 'SUBMITTED';
  let eventSponsorsMaterialized = 0;
  const results: Array<'claimed' | 'rejected'> = [];
  let claimed = 0;
  let rejected = 0;
  for (let i = 0; i < input.attempts; i += 1) {
    // Models updateMany({ where: { status: 'SUBMITTED' } }) → count === 1.
    if (status !== 'SUBMITTED') {
      results.push('rejected');
      rejected += 1;
      continue;
    }
    status = 'APPROVED';
    eventSponsorsMaterialized += 1;
    claimed += 1;
    results.push('claimed');
  }
  return { claimed, rejected, eventSponsorsMaterialized, results };
}

const trimmedRequired = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `${label} must be at least ${min} characters`)
    .max(max, `${label} must be at most ${max} characters`);

/**
 * Public media-partner application form schema (client + server).
 * Honeypot `companyUrl` is stripped before any DB write (bots fill website-
 * like fields; humans never see this trap).
 */
export const mediaPartnerApplicationFormSchema = z.object({
  orgName: trimmedRequired('Organization name', 2, 200),
  website: httpUrlOrEmptySchema('Website'),
  logoUrl: httpUrlOrEmptySchema('Logo URL'),
  description: z
    .string()
    .trim()
    .max(2000, 'Description must be at most 2000 characters')
    .optional()
    .or(z.literal('')),
  contactName: trimmedRequired('Contact name', 2, 200),
  contactEmail: z
    .string()
    .trim()
    .email('Please enter a valid email address')
    .max(320, 'Email is too long'),
  /** MEDIA-kind SponsorTier id (Logo or Email). */
  tierId: z.string().trim().min(1, 'Please choose a media partner tier'),
  ctaTitle: z
    .string()
    .trim()
    .max(120, 'CTA title must be at most 120 characters')
    .optional()
    .or(z.literal('')),
  ctaDescription: z
    .string()
    .trim()
    .max(1000, 'CTA description must be at most 1000 characters')
    .optional()
    .or(z.literal('')),
  ctaUrl: httpUrlOrEmptySchema('CTA URL'),
  ctaLabel: z
    .string()
    .trim()
    .max(40, 'CTA label must be at most 40 characters')
    .optional()
    .or(z.literal('')),
  /** Honeypot — bots fill this; humans never see it. */
  companyUrl: z.string().optional(),
});

export type MediaPartnerApplicationFormData = z.infer<
  typeof mediaPartnerApplicationFormSchema
>;

export const mediaPartnerApplicationDecisionSchema = z.object({
  status: z.enum(['APPROVED', 'DENIED']),
  reviewNotes: z
    .string()
    .trim()
    .max(2000, 'Review notes must be at most 2000 characters')
    .optional()
    .nullable(),
});

export type MediaPartnerApplicationDecision = z.infer<
  typeof mediaPartnerApplicationDecisionSchema
>;

/** Canonical benefit names seeded on MEDIA tiers (#1248). */
export const MEDIA_PARTNER_BENEFIT = {
  pressCredentials: 'Sponsored press credentials',
  compTickets: 'Complimentary tickets',
  promotionalEmail: 'Promotional email to your list',
} as const;

/**
 * True when a SponsorBenefit name is the sponsored-press-slot quota line.
 * Matching is case-insensitive and allows minor wording variants.
 */
export function isPressCredentialBenefitName(name: string): boolean {
  const n = name.trim().toLowerCase();
  return (
    n.includes('sponsored press') ||
    n.includes('press credential') ||
    n === MEDIA_PARTNER_BENEFIT.pressCredentials.toLowerCase()
  );
}

/**
 * Optional CTA fields for EventSponsor (VirtualBoothOffer shape).
 * Empty strings normalize to null; default label applied only when URL set.
 */
export function normalizeEventSponsorCta(input: {
  ctaTitle?: string | null;
  ctaDescription?: string | null;
  ctaUrl?: string | null;
  ctaLabel?: string | null;
}): {
  ctaTitle: string | null;
  ctaDescription: string | null;
  ctaUrl: string | null;
  ctaLabel: string | null;
} {
  const ctaUrl =
    typeof input.ctaUrl === 'string' && input.ctaUrl.trim()
      ? input.ctaUrl.trim()
      : null;
  if (ctaUrl) {
    // Validate when present (throws ZodError on bad URL).
    httpUrlSchema('CTA URL').parse(ctaUrl);
  }
  const ctaTitle =
    typeof input.ctaTitle === 'string' && input.ctaTitle.trim()
      ? input.ctaTitle.trim().slice(0, 120)
      : null;
  const ctaDescription =
    typeof input.ctaDescription === 'string' && input.ctaDescription.trim()
      ? input.ctaDescription.trim().slice(0, 1000)
      : null;
  let ctaLabel =
    typeof input.ctaLabel === 'string' && input.ctaLabel.trim()
      ? input.ctaLabel.trim().slice(0, 40)
      : null;
  if (ctaUrl && !ctaLabel) ctaLabel = 'Learn more';
  if (!ctaUrl) {
    return {
      ctaTitle: null,
      ctaDescription: null,
      ctaUrl: null,
      ctaLabel: null,
    };
  }
  return { ctaTitle, ctaDescription, ctaUrl, ctaLabel };
}
