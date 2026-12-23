/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Map community partners for the public Partners page and apply the sponsor-logo guard so generated
 * geometric placeholders do not render.
 */

import { resolvePublicSponsorLogoUrl } from '@/lib/sponsor-logo';

export type PublicPartnerSource = {
  id: string;
  companyName: string;
  logoUrl: string | null;
  website: string | null;
};

export type PublicPartnerView = {
  id: string;
  companyName: string;
  /** Resolved logo URL, or null → render company-name wordmark. */
  logoUrl: string | null;
  website: string | null;
};

/** Apply the public sponsor-logo rules to every community partner. */
export function mapPartnersForPublicPage(
  partners: PublicPartnerSource[]
): PublicPartnerView[] {
  return partners.map((partner) => ({
    id: partner.id,
    companyName: partner.companyName,
    website: partner.website,
    logoUrl: resolvePublicSponsorLogoUrl({
      logoUrl: partner.logoUrl,
      companyName: partner.companyName,
    }),
  }));
}
