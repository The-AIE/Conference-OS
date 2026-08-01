/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Organization — the site identity singleton.
 *
 * Exactly one row per deployment. It exists so the public site's branding is
 * data an organizer edits rather than string literals compiled into
 * src/app/page.tsx, which is what made this codebase serve exactly one
 * conference.
 *
 * Validation lives here as PURE functions so it can be unit-tested without a
 * database, and so the server action and any future API surface share one
 * definition of "valid" rather than drifting apart.
 */

import type { Organization } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withSerializableRetry } from '@/lib/prisma-retry';

/** Fields an organizer may edit. `id`, timestamps and relations are excluded. */
export const ORGANIZATION_TEXT_FIELDS = [
  'name',
  'tagline',
  'logoUrl',
  'faviconUrl',
  'location',
  'blurb',
  'heroHeadline',
  'heroSubhead',
  'sizzleVideoUrl',
  'sizzlePosterUrl',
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
  'faviconUrl',
  'sizzleVideoUrl',
  'sizzlePosterUrl',
  'newsletterUrl',
  'linkedinUrl',
  'youtubeUrl',
  'xUrl',
  'instagramUrl',
  'facebookUrl',
];

export type OrganizationFormInput = Partial<Record<OrganizationTextField, string>> & {
  featuredEventId?: string | null;
};

export type OrganizationFieldErrors = Partial<Record<OrganizationTextField, string>>;

/** True for an absolute URL, or a site-relative path beginning with a slash. */
export function isValidUrlOrPath(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return true; // optional
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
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
    if (value !== undefined && !isValidUrlOrPath(value)) {
      errors[field] = 'Enter a full URL (https://…) or a site path starting with /.';
    }
  }

  if (input.contactEmail !== undefined && !isValidEmail(input.contactEmail)) {
    errors.contactEmail = 'Enter a valid email address.';
  }

  return errors;
}

/** Normalise for storage: trim everything, and store empty strings as null. */
export function normalizeOrganizationInput(
  input: OrganizationFormInput
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const field of ORGANIZATION_TEXT_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    const trimmed = value.trim();
    out[field] = trimmed === '' ? null : trimmed;
  }
  // name is required, so never let it become null.
  if (out.name === null) delete out.name;
  return out;
}

/**
 * Read the singleton.
 *
 * Returns null when the row is absent AND when the table itself does not
 * exist (Prisma P2021). The Organization migration may not be applied yet, and
 * a fresh install has to render rather than 500 — the same decision made in
 * src/lib/homepage-data.ts.
 */
export async function getOrganization(): Promise<Organization | null> {
  try {
    return await prisma.organization.findFirst();
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2021') {
      console.warn(
        '[organization] table does not exist yet; run the migration. Using defaults.'
      );
      return null;
    }
    throw error;
  }
}

/**
 * Admin-side accessor: create a default row on first visit so the settings
 * form always has something to edit. Unlike getOrganization this does not
 * swallow P2021 — an organizer opening the settings page needs to know the
 * migration has not been applied, rather than silently editing nothing.
 *
 * Organization is a singleton with no DB-level uniqueness constraint of its
 * own, so this find-then-create is wrapped in withSerializableRetry (#994)
 * — the same guard applied to every other Organization writer in this
 * codebase (saveOrganization, saveFirstRunOrgIdentity) — even though this
 * particular accessor currently has no production caller. It is exported,
 * so a future caller inherits the guard automatically instead of silently
 * reintroducing the race.
 */
export async function getOrCreateOrganization(): Promise<Organization> {
  return withSerializableRetry(async (tx) => {
    const existing = await tx.organization.findFirst();
    if (existing) return existing;
    return tx.organization.create({ data: { name: 'ConferenceOS' } });
  });
}
