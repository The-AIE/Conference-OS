/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Community Partners (#320) — free sponsor tier + scholarship-quota partner orgs.
 *
 * No new schema:
 * - Logo / public listing: EventSponsor on a free SponsorTier (price === 0,
 *   name "Community Partner").
 * - Free-pass quota: AffiliateOrganization (ScholarshipApplication.affiliateOrganizationId).
 * - Cross-link: structured marker line in notes on both records.
 */

import { z } from 'zod';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

export const COMMUNITY_PARTNER_TIER_NAME = 'Community Partner';
export const COMMUNITY_PARTNER_MARKER = 'cos:communityPartner';

const MARKER_LINE_RE =
  /^\[cos:communityPartner(?:\s+affiliateOrgId=([^\s\]]+))?(?:\s+eventSponsorId=([^\s\]]+))?\]\s*$/m;

export type CommunityPartnerTierLike = {
  name: string;
  price: number;
  kind?: string | null;
};

/** Free LEVEL tier named "Community Partner" (price 0). */
export function isCommunityPartnerTier(tier: CommunityPartnerTierLike): boolean {
  if (tier.price !== 0) return false;
  if (tier.kind != null && tier.kind !== 'LEVEL') return false;
  return tier.name.trim().toLowerCase() === COMMUNITY_PARTNER_TIER_NAME.toLowerCase();
}

export function encodeCommunityPartnerNotes(meta: {
  affiliateOrgId?: string | null;
  eventSponsorId?: string | null;
  freeText?: string | null;
}): string {
  const parts = [COMMUNITY_PARTNER_MARKER];
  if (meta.affiliateOrgId) parts.push(`affiliateOrgId=${meta.affiliateOrgId}`);
  if (meta.eventSponsorId) parts.push(`eventSponsorId=${meta.eventSponsorId}`);
  const marker = `[${parts.join(' ')}]`;
  const free = meta.freeText?.trim() ?? '';
  return free ? `${marker}\n${free}` : marker;
}

export function parseCommunityPartnerNotes(notes: string | null | undefined): {
  isCommunityPartner: boolean;
  affiliateOrgId: string | null;
  eventSponsorId: string | null;
  freeText: string;
} {
  if (!notes || !notes.includes(COMMUNITY_PARTNER_MARKER)) {
    return {
      isCommunityPartner: false,
      affiliateOrgId: null,
      eventSponsorId: null,
      freeText: notes?.trim() ?? '',
    };
  }
  const match = notes.match(MARKER_LINE_RE);
  const freeText = notes
    .split('\n')
    .filter((line) => !MARKER_LINE_RE.test(line.trim()) && line.trim() !== '')
    .join('\n')
    .trim();
  return {
    isCommunityPartner: true,
    affiliateOrgId: match?.[1] ?? null,
    eventSponsorId: match?.[2] ?? null,
    freeText,
  };
}

/** Used = APPROVED scholarship applications tied to the partner org. */
export function computePartnerQuotaUsage(quota: number, approvedCount: number): {
  quota: number;
  used: number;
  remaining: number;
} {
  const q = Math.max(0, Math.floor(quota));
  const used = Math.max(0, Math.floor(approvedCount));
  return {
    quota: q,
    used,
    remaining: Math.max(0, q - used),
  };
}

const optionalTrimmed = z
  .string()
  .max(500)
  .optional()
  .nullable()
  .transform((v) => {
    if (v == null) return null;
    const t = v.trim();
    return t === '' ? null : t;
  });

export const communityPartnerInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  logoUrl: z
    .string()
    .max(2048)
    .optional()
    .nullable()
    .transform((v) => {
      if (v == null) return null;
      const t = v.trim();
      return t === '' ? null : t;
    }),
  quota: z.number().int().min(0).max(100_000),
  website: optionalTrimmed,
  contactName: optionalTrimmed,
  contactEmail: optionalTrimmed,
  notes: z
    .string()
    .max(5000)
    .optional()
    .nullable()
    .transform((v) => {
      if (v == null) return null;
      const t = v.trim();
      return t === '' ? null : t;
    }),
});

export type CommunityPartnerFormInput = z.input<typeof communityPartnerInputSchema>;
export type CommunityPartnerParsedInput = z.output<typeof communityPartnerInputSchema>;

export function parseCommunityPartnerInput(
  input: CommunityPartnerFormInput
):
  | { ok: true; value: CommunityPartnerParsedInput & { logoUrl: string | null } }
  | { ok: false; error: string } {
  const parsed = communityPartnerInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: first?.message ?? 'Invalid partner input' };
  }

  let logoUrl: string | null = parsed.data.logoUrl;
  if (logoUrl) {
    try {
      logoUrl = normalizeOptionalHttpUrl(logoUrl, {
        label: 'Logo URL',
        kind: 'image',
      });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid logo URL',
      };
    }
  }

  let website: string | null = parsed.data.website;
  if (website) {
    try {
      website = normalizeOptionalHttpUrl(website, { label: 'Website' });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid website URL',
      };
    }
  }

  if (parsed.data.contactEmail) {
    const email = parsed.data.contactEmail;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: 'Invalid contact email' };
    }
  }

  return {
    ok: true,
    value: {
      ...parsed.data,
      logoUrl,
      website,
    },
  };
}

/** Synthetic contact email when organizer does not provide one (Sponsor requires email). */
export function syntheticPartnerContactEmail(name: string, eventId: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'partner';
  const suffix = eventId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'event';
  return `community-partner+${slug}.${suffix}@partners.local`;
}
