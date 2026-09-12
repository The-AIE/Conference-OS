/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Organization form validation — pure helpers only (no DB).
 *
 * Split from organization.ts so the organizer client can pre-validate before
 * calling the server action (#1209) without pulling prisma / server-only into
 * the browser bundle. organization.ts re-exports these for server callers and
 * existing unit tests.
 *
 * URL-field shape checks live in url-field-guard.ts so the same client-safe
 * guard is shared with event settings and any future form that posts a URL.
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
 * Image URL columns that organizers sometimes paste as inlined `data:` URIs
 * (issue #1209). These are URL fields — not file storage — so inlined base64
 * must be rejected with a specific message, and never posted through a server
 * action (a multi-MB WebP exceeds Next's default 1MB body limit and the save
 * fails with a generic client catch, not a field error).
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
  /** #1745: distinct from featuredEventId. Empty string means unset. */
  sponsorshipInboxEventId?: string | null;
};

export type OrganizationFieldErrors = Partial<Record<OrganizationTextField, string>>;

/** Re-export shared path/URL shape check (site-relative paths allowed). */
export { isValidUrlOrPath };

/**
 * Field-level URL check with specific, actionable messages (#1209).
 * Thin wrapper over the shared client-safe guard; keeps site-relative paths
 * valid for seeded brand defaults.
 */
export function organizationUrlFieldError(value: string): string | undefined {
  return urlFieldError(value, {
    maxLength: ORGANIZATION_URL_MAX_LENGTH,
    allowSiteRelativePath: true,
  });
}

/** #1983: the parent bar label is a short brand name, never a sentence. */
export const ORGANIZATION_PARENT_SITE_NAME_MAX_LENGTH = 80;

/**
 * #1983: parent-site fields. The URL must be an absolute https URL: it is an
 * off-site destination on every public page, so a site path or http:// link
 * is always a mistake. Shape and length go through the shared URL guard, then
 * https through the navigation editor's external-link validator. A schemeless
 * bare domain passes and is promoted to https:// on save, like other URL fields.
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
 * Validate a submitted form. Returns field-level errors rather than throwing,
 * so the UI can mark the offending input instead of showing one opaque banner.
 * An empty object means valid.
 *
 * Safe to run on the client (pure). Call it before the server action so
 * oversized/inlined image values are rejected without hitting the 1MB body
 * limit (#1209).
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
 * Normalise for storage: trim everything, store empty strings as null, and
 * promote schemeless bare domains on URL fields to `https://…` (#1115).
 * Site-relative paths (`/brand/…`) and already-schemed http(s) URLs are
 * left unchanged.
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
