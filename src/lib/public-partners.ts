/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public Partners page presentation (#736).
 *
 * Maps community-partner-tier EventSponsor rows (from
 * `listPublicCommunityPartners`) through the same logo guard as the
 * sponsors wall (#718) so DiceBear geometric placeholders never render.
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

/** Apply #718 logo resolution to each community partner row. */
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
