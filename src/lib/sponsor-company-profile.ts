/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { z } from 'zod';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';
import { resolvePublicSponsorLogoUrl } from '@/lib/sponsor-logo';

export const companyFields = z.object({
  companyName: z.string().trim().min(1).max(120),
  website: httpUrlOrEmptySchema('Website').unwrap().transform(value => value || null),
  description: z.string().trim().transform(value => value || null),
}).strict();

export const companyLogo = httpUrlOrEmptySchema('Logo URL', undefined, 'image')
  .unwrap().transform(value => value || null);

// Omit an unchanged logo, including an existing local asset. An empty string clears it.
export const companyProfile = companyFields.extend({ logoUrl: companyLogo.optional() });
export type CompanyProfileInput = z.input<typeof companyProfile>;

export function previewLogo(companyName: string, value: string | null) {
  // Existing event and company artwork may live under a site-relative path.
  const local = value && /^\/(?![\\/])[^\\\s]*$/.test(value);
  const logoUrl = local ? value : companyLogo.safeParse(value ?? '').data;
  return resolvePublicSponsorLogoUrl({ logoUrl, companyName });
}
