/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1970: validated PATCH writer for the Organization's homepage fields
 * (hero copy, sizzle reel, hero background media, featured event, curated
 * past speakers). The MCP tool `update_organization_homepage` is its caller.
 *
 * Text and URL fields reuse the organizer form's own validator and
 * normalizer (`organizationUrlFieldError`, `normalizeOrganizationInput`), so
 * an MCP edit and a form save accept, reject, trim and promote exactly the
 * same values. `featuredSpeakerNames` had no writer anywhere before this
 * module; its validator lives here.
 */

import {
  normalizeOrganizationInput,
  organizationParentSiteFieldError,
  organizationUrlFieldError,
  ORGANIZATION_URL_FIELDS,
  type OrganizationFormInput,
  type OrganizationTextField,
} from '@/lib/organization-form';
import { withSerializableRetry } from '@/lib/prisma-retry';

export const ORGANIZATION_HOMEPAGE_TEXT_FIELDS = [
  'heroHeadline',
  'heroSubhead',
  'sizzleVideoUrl',
  'sizzlePosterUrl',
  'heroBackgroundImageUrl',
  'heroBackgroundVideoUrl',
  'heroBackgroundPosterUrl',
  // #1983: parent brand site for the two-bar public header.
  'parentSiteUrl',
  'parentSiteName',
] as const satisfies readonly OrganizationTextField[];

export type OrganizationHomepageTextField =
  (typeof ORGANIZATION_HOMEPAGE_TEXT_FIELDS)[number];

/** Curated grid lists are short; a long list is a mistake, not a use case. */
export const MAX_FEATURED_SPEAKER_NAMES = 50;
export const MAX_FEATURED_SPEAKER_NAME_LENGTH = 120;

/** Speaker names are matched exactly against Session.speakerName. */
const UNSAFE_NAME_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

export interface OrganizationHomepagePatchInput {
  text: Partial<Record<OrganizationHomepageTextField, string | null>>;
  /** undefined = keep; null or '' = un-feature; string = event id. */
  featuredEventId?: string | null;
  /** undefined = keep; any other value is validated as a name list. */
  featuredSpeakerNames?: unknown;
}

export type OrganizationHomepageData = Partial<
  Record<OrganizationHomepageTextField, string | null>
> & {
  featuredEventId?: string | null;
  featuredSpeakerNames?: string[];
};

export class OrganizationHomepageWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrganizationHomepageWriteError';
  }
}

/**
 * Trim, drop exact duplicates (first occurrence wins, order preserved), and
 * reject anything that could never match a stored speaker name. An empty list
 * is valid: it un-curates the grid, which then falls back to recent speakers.
 */
export function normalizeFeaturedSpeakerNames(
  value: unknown,
): { names: string[] } | { error: string } {
  if (!Array.isArray(value)) {
    return { error: 'featuredSpeakerNames must be an array of speaker names.' };
  }
  if (value.length > MAX_FEATURED_SPEAKER_NAMES) {
    return {
      error: `featuredSpeakerNames accepts at most ${MAX_FEATURED_SPEAKER_NAMES} names.`,
    };
  }
  const seen = new Set<string>();
  const names: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const raw: unknown = value[index];
    if (typeof raw !== 'string') {
      return { error: `featuredSpeakerNames[${index}] must be a string.` };
    }
    const name = raw.trim();
    if (name.length === 0) {
      return { error: `featuredSpeakerNames[${index}] is empty.` };
    }
    if (name.length > MAX_FEATURED_SPEAKER_NAME_LENGTH) {
      return {
        error: `featuredSpeakerNames[${index}] is longer than ${MAX_FEATURED_SPEAKER_NAME_LENGTH} characters.`,
      };
    }
    if (UNSAFE_NAME_CHARS.test(name)) {
      return {
        error: `featuredSpeakerNames[${index}] contains control or invisible characters.`,
      };
    }
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return { names };
}

/**
 * Validate and normalize a PATCH. Only keys present in the input appear in
 * `data`, so omitted fields keep their stored value.
 */
export function buildOrganizationHomepageData(
  input: OrganizationHomepagePatchInput,
): { data: OrganizationHomepageData } | { errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const urlFields: ReadonlySet<string> = new Set(ORGANIZATION_URL_FIELDS);

  // The organizer form treats an empty input as "clear"; null means the same.
  const formInput: OrganizationFormInput = {};
  for (const field of ORGANIZATION_HOMEPAGE_TEXT_FIELDS) {
    if (!Object.hasOwn(input.text, field)) continue;
    const value = input.text[field];
    const asForm = value ?? '';
    // Every supplied URL value goes through the form's validator, blanks
    // included: it accepts an empty field but rejects an oversized one, so a
    // whitespace payload can never silently clear a stored URL (Codex r1).
    if (urlFields.has(field)) {
      const message = organizationUrlFieldError(asForm);
      if (message) errors[field] = message;
    }
    // #1983: same https-only check and name cap as the organizer form.
    if (field === 'parentSiteUrl' || field === 'parentSiteName') {
      const message = organizationParentSiteFieldError(field, asForm);
      if (message) errors[field] = message;
    }
    formInput[field] = asForm;
  }

  let featuredSpeakerNames: string[] | undefined;
  if (input.featuredSpeakerNames !== undefined) {
    const parsed = normalizeFeaturedSpeakerNames(input.featuredSpeakerNames);
    if ('error' in parsed) errors.featuredSpeakerNames = parsed.error;
    else featuredSpeakerNames = parsed.names;
  }

  if (Object.keys(errors).length > 0) return { errors };

  const data: OrganizationHomepageData = {
    ...(normalizeOrganizationInput(formInput) as Partial<
      Record<OrganizationHomepageTextField, string | null>
    >),
  };
  if (input.featuredEventId !== undefined) {
    const id = input.featuredEventId?.trim() ?? '';
    data.featuredEventId = id === '' ? null : id;
  }
  if (featuredSpeakerNames !== undefined) {
    data.featuredSpeakerNames = featuredSpeakerNames;
  }
  return { data };
}

const ORGANIZATION_HOMEPAGE_SELECT = {
  id: true,
  heroHeadline: true,
  heroSubhead: true,
  sizzleVideoUrl: true,
  sizzlePosterUrl: true,
  heroBackgroundImageUrl: true,
  heroBackgroundVideoUrl: true,
  heroBackgroundPosterUrl: true,
  parentSiteUrl: true,
  parentSiteName: true,
  featuredEventId: true,
  featuredSpeakerNames: true,
  featuredEvent: { select: { slug: true } },
} as const;

/**
 * Apply a validated PATCH to the Organization singleton. Never creates the
 * row: an install without one has not finished setup, and inventing a site
 * identity from an API call would be wrong. Returns the stored values plus
 * the previous featured event's slug so callers can refresh both pages.
 */
export async function writeOrganizationHomepage(data: OrganizationHomepageData) {
  try {
    return await withSerializableRetry(async (tx) => {
      const existing = await tx.organization.findFirst({
        select: { id: true, featuredEvent: { select: { slug: true } } },
      });
      if (!existing) {
        throw new OrganizationHomepageWriteError(
          'No organization exists yet. Complete site setup first.',
        );
      }
      if (typeof data.featuredEventId === 'string') {
        const event = await tx.event.findUnique({
          where: { id: data.featuredEventId },
          select: { id: true },
        });
        if (!event) {
          throw new OrganizationHomepageWriteError('Featured event not found.');
        }
      }
      const updated = await tx.organization.update({
        where: { id: existing.id },
        data,
        select: ORGANIZATION_HOMEPAGE_SELECT,
      });
      return {
        ...updated,
        previousFeaturedEventSlug: existing.featuredEvent?.slug ?? null,
      };
    });
  } catch (error) {
    if (error instanceof OrganizationHomepageWriteError) throw error;
    const code = (error as { code?: string } | null)?.code;
    if (code === 'P2002') {
      throw new OrganizationHomepageWriteError(
        'That event is already featured by another organization.',
      );
    }
    if (code === 'P2003' || code === 'P2025') {
      throw new OrganizationHomepageWriteError('Featured event not found.');
    }
    throw error;
  }
}
