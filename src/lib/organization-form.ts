/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * Validate organization forms with pure client-safe helpers; database writes remain in
 * organization.ts.
 */

import {
  URL_FIELD_MAX_LENGTH,
  isValidUrlOrPath,
  normalizeSchemelessBareDomain,
  urlFieldError,
} from '@/lib/url-field-guard';
import { validateExternalHref } from '@/lib/nav-href-validate';

/** Fields an organizer may edit. `id`, timestamps and relations are excluded. */
export const ORGANIZATION_TEXT_FIELDS = [
  'name',
  'tagline',
  'logoUrl',
  'markSvgUrl',
  'faviconUrl',
  'location',
  'blurb',
  'parentSiteUrl',
  'parentSiteName',
  'heroHeadline',
  'heroSubhead',
  'sizzleVideoUrl',
  'sizzlePosterUrl',
  'heroBackgroundImageUrl',
  'heroBackgroundVideoUrl',
  'heroBackgroundPosterUrl',
  'contactEmail',
  'newsletterUrl',
  'linkedinUrl',
  'youtubeUrl',
  'xUrl',
  'instagramUrl',
  'facebookUrl',
] as const;

export type OrganizationTextField = (typeof ORGANIZATION_TEXT_FIELDS)[number];

/**
 * Fields validated as URLs.
 *
 * logoUrl, faviconUrl and sizzlePosterUrl are commonly site-relative paths
 * (`/brand/space-jam-lockup.svg`), so a leading-slash path counts as valid —
 * rejecting those would make the seeded defaults un-saveable through the UI,
 * which is exactly the kind of inconsistency that erodes trust in a form.
 */
export const ORGANIZATION_URL_FIELDS: readonly OrganizationTextField[] = [
  'logoUrl',
  'markSvgUrl',
  'faviconUrl',
  'sizzleVideoUrl',
  'sizzlePosterUrl',
  'heroBackgroundImageUrl',
  'heroBackgroundVideoUrl',
  'heroBackgroundPosterUrl',
  'newsletterUrl',
  'linkedinUrl',
  'youtubeUrl',
  'xUrl',
  'instagramUrl',
  'facebookUrl',
];

/**
 * Reject data URIs in organization image URL fields before submission. These fields store URLs, not
 * inline file data.
 */
export const ORGANIZATION_IMAGE_URL_FIELDS: readonly OrganizationTextField[] = [
  'logoUrl',
  'markSvgUrl',
  'faviconUrl',
  'sizzlePosterUrl',
  'heroBackgroundImageUrl',
  'heroBackgroundPosterUrl',
];

/**
 * Hard cap on every URL field. Matches shared `URL_FIELD_MAX_LENGTH` /
 * `DEFAULT_HTTP_URL_MAX_LENGTH`. A real URL never needs more; a base64 data
 * URI often does — rejecting early keeps the payload under the server-action
 * body limit.
 */
export const ORGANIZATION_URL_MAX_LENGTH = URL_FIELD_MAX_LENGTH;

export type OrganizationFormInput = Partial<Record<OrganizationTextField, string>> & {
  featuredEventId?: string | null;
  /** This field is distinct from featuredEventId; an empty string unsets it. */
  sponsorshipInboxEventId?: string | null;
};

export type OrganizationFieldErrors = Partial<Record<OrganizationTextField, string>>;

/** Re-export shared path/URL shape check (site-relative paths allowed). */
export { isValidUrlOrPath };

/** Return actionable URL validation errors while allowing seeded site-relative brand paths. */
export function organizationUrlFieldError(value: string): string | undefined {
  return urlFieldError(value, {
    maxLength: ORGANIZATION_URL_MAX_LENGTH,
    allowSiteRelativePath: true,
  });
}

/** Limit the parent-bar label to a short brand name rather than a sentence. */
export const ORGANIZATION_PARENT_SITE_NAME_MAX_LENGTH = 80;

/**
 * Validate parent-site fields as absolute HTTPS URLs. Promote a valid bare domain to HTTPS on save,
 * consistent with other URL fields.
 */
export function organizationParentSiteFieldError(
  field: 'parentSiteUrl' | 'parentSiteName',
  value: string
): string | undefined {
  if (field === 'parentSiteName') {
    return value.trim().length > ORGANIZATION_PARENT_SITE_NAME_MAX_LENGTH
      ? `Parent site name must be ${ORGANIZATION_PARENT_SITE_NAME_MAX_LENGTH} characters or fewer.`
      : undefined;
  }
  const shape = urlFieldError(value, {
    maxLength: ORGANIZATION_URL_MAX_LENGTH,
    allowSiteRelativePath: false,
    label: 'Parent site URL',
  });
  if (shape) return shape;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const https = validateExternalHref(normalizeSchemelessBareDomain(trimmed));
  return https.ok ? undefined : `Parent site URL: ${https.reason}`;
}

/** Deliberately permissive: shape check only, never a deliverability claim. */
export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true; // optional
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

/**
 * Validate organization form submissions into field-level errors without throwing so the client can
 * mark each control. Run this pure check before the server action to reject oversized inline image
 * data before Next.js request limits.
 */
export function validateOrganizationInput(
  input: OrganizationFormInput
): OrganizationFieldErrors {
  const errors: OrganizationFieldErrors = {};

  if (!input.name || input.name.trim() === '') {
    errors.name = 'A site name is required — it appears in the nav, footer and page titles.';
  }

  for (const field of ORGANIZATION_URL_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    const fieldError = organizationUrlFieldError(value);
    if (fieldError) errors[field] = fieldError;
  }

  for (const field of ['parentSiteUrl', 'parentSiteName'] as const) {
    const value = input[field];
    if (value === undefined) continue;
    const fieldError = organizationParentSiteFieldError(field, value);
    if (fieldError) errors[field] = fieldError;
  }

  if (input.contactEmail !== undefined && !isValidEmail(input.contactEmail)) {
    errors.contactEmail = 'Enter a valid email address.';
  }

  return errors;
}

/**
 * Trim submitted organization fields, store blank strings as null, and promote valid bare domains
 * to HTTPS. Preserve allowed site-relative paths and already-schemed HTTP or HTTPS URLs.
 */
export function normalizeOrganizationInput(
  input: OrganizationFormInput
): Record<string, string | null> {
  const urlFieldSet: ReadonlySet<string> = new Set([
    ...ORGANIZATION_URL_FIELDS,
    'parentSiteUrl',
  ]);
  const out: Record<string, string | null> = {};
  for (const field of ORGANIZATION_TEXT_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    let trimmed = value.trim();
    if (trimmed !== '' && urlFieldSet.has(field)) {
      trimmed = normalizeSchemelessBareDomain(trimmed);
    }
    out[field] = trimmed === '' ? null : trimmed;
  }
  // name is required, so never let it become null.
  if (out.name === null) delete out.name;
  return out;
}
