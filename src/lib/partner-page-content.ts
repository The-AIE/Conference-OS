/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public partner-page fields (#889). Preview, detail and directory share this
 * mapping. Snapshots store only these six fields — never contacts, tickets,
 * discount codes or credentials.
 */

import { z } from 'zod';
import { validateSafeFreeText } from '@/lib/input-security';
import { resolvePublicSponsorLogoUrl } from '@/lib/sponsor-logo';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';

/** Characters no page text may hold. */
export const PAGE_TEXT_DISALLOWED = /[<>\p{Cc}\p{Cs}\p{Bidi_Control}]/u;
const DISALLOWED = PAGE_TEXT_DISALLOWED;

const text = (max: number, multiline = false) =>
  z.string().max(max)
    .refine((value) => !DISALLOWED.test(multiline ? value.replace(/[\r\n]/g, '') : value))
    .trim()
    .min(1)
    .refine((value) => validateSafeFreeText(value, { maxLength: max }).ok);

const optionalText = (max: number, multiline = false) =>
  z.union([z.string().max(max), z.null()]).transform((value, context) => {
    if (value === null || value.trim() === '') return null;
    const parsed = text(max, multiline).safeParse(value);
    if (!parsed.success) {
      context.addIssue({ code: 'custom', message: 'Invalid text' });
      return z.NEVER;
    }
    return parsed.data;
  });

const link = httpUrlOrEmptySchema('Link').unwrap().pipe(z.string().min(1));
const optionalLink = z.union([z.string(), z.null()]).transform((value, context) => {
  if (value === null || value.trim() === '') return null;
  const parsed = link.safeParse(value);
  if (!parsed.success) {
    context.addIssue({ code: 'custom', message: 'Invalid link' });
    return z.NEVER;
  }
  return parsed.data;
});

const optionalLogo = z.union([z.string(), z.null()]).transform((value, context) => {
  if (value === null || value.trim() === '') return null;
  const parsed = httpUrlOrEmptySchema('Logo', undefined, 'image').unwrap()
    .pipe(z.string().min(1)).safeParse(value);
  if (!parsed.success) {
    context.addIssue({ code: 'custom', message: 'Invalid logo' });
    return z.NEVER;
  }
  return parsed.data;
});

const item = z.object({ label: text(80), url: link }).strict();

export const partnerPageContent = z.object({
  name: text(120),
  logoUrl: optionalLogo,
  description: optionalText(4000, true),
  website: optionalLink,
  socialLinks: z.array(item).max(12),
  callToAction: item.nullable(),
}).strict();

export type PartnerPageContent = z.infer<typeof partnerPageContent>;

export type PartnerPagePublicFields = PartnerPageContent & {
  logoUrl: string | null;
};

function project(fields: PartnerPageContent): PartnerPagePublicFields {
  return {
    ...fields,
    logoUrl: resolvePublicSponsorLogoUrl({
      companyName: fields.name,
      logoUrl: fields.logoUrl,
    }),
  };
}

/** Preview uses the same six fields the public detail and directory will read. */
export function previewPartnerPageContent(input: unknown): PartnerPagePublicFields | null {
  const parsed = partnerPageContent.safeParse(input);
  return parsed.success ? project(parsed.data) : null;
}

/** Directory cards reuse the shared mapping and keep only list fields. */
export function partnerPageDirectoryFields(fields: PartnerPagePublicFields) {
  return { name: fields.name, logoUrl: fields.logoUrl, website: fields.website };
}

/** Public callers serve this only after confirming the page is published. */
export function publishedPartnerPageContent(
  page: { status: string; published: unknown },
): PartnerPagePublicFields | null {
  return page.status === 'PUBLISHED' ? previewPartnerPageContent(page.published) : null;
}
