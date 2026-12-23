/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Represent community partners with a free Community Partner sponsor tier for public branding and
 * an AffiliateOrganization for scholarship quotas. Cross-link the records using structured note
 * markers.
 */

import { z } from 'zod';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';
import { shortTextTrimmed } from '@/lib/schemas';

export const COMMUNITY_PARTNER_TIER_NAME = 'Community Partner';
const COMMUNITY_PARTNER_MARKER = 'cos:communityPartner';

/**
 * Identify free LEVEL partner tiers through a shared name registry so another partner kind requires
 * one entry rather than duplicated predicates and queries. Dedicated MEDIA tiers are recognized by
 * the resolver separately.
 */
export const PARTNER_KINDS = ['media', 'community'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];

export const PARTNER_TIER_NAME: Record<PartnerKind, string> = {
  media: 'Media Partner',
  community: COMMUNITY_PARTNER_TIER_NAME,
};

/** Public section headings, in render order (media first — press before peers). */
export const PARTNER_GROUP_LABEL: Record<PartnerKind, string> = {
  media: 'Media Partners',
  community: 'Community Partners',
};

export const PARTNER_GROUP_BLURB: Record<PartnerKind, string> = {
  media: 'Publications and shows covering the event.',
  community: 'Aligned community organizations supporting the event.',
};

export const MEDIA_PARTNER_TIER_NAME = PARTNER_TIER_NAME.media;

const MARKER_LINE_RE =
  /^\[cos:communityPartner(?:\s+affiliateOrgId=([^\s\]]+))?(?:\s+eventSponsorId=([^\s\]]+))?\]\s*$/m;
const RETIRED_GRANT_LINE_RE = /^\[cos:retiredPartnerGrants((?:\s+reg=[^\s\]]+)*)\]\s*$/m;
const RETIRED_PARTNER_LINE_RE = /^\[cos:retiredCommunityPartner\]\s*$/m;
const RETIRED_SPONSOR_LINE_RE = /^\[cos:retiredPartnerSponsor\s+sponsorId=([^\s\]]+)\]\s*$/m;
export const RETIRED_COMMUNITY_PARTNER_MARKER = '[cos:retiredCommunityPartner]';
export const RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX = '@tombstone.invalid';

export function retiredPartnerTombstoneEmail(eventSponsorId: string): string {
  return `retired-${eventSponsorId}${RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX}`;
}

export function isRetiredPartnerTombstoneEmail(email: string | null | undefined): boolean {
  return Boolean(email?.endsWith(RETIRED_PARTNER_TOMBSTONE_EMAIL_SUFFIX));
}

export type CommunityPartnerTierLike = {
  name: string;
  price: number;
  kind?: string | null;
};

/**
 * Which partner kind a tier represents, or null when it is an ordinary
 * (paid, or differently named) tier. A free tier is only a partner tier if
 * its name matches a registered kind — a $0 "Friends of the Conference"
 * tier is still just a sponsor tier.
 */
export function partnerKindForTier(
  tier: CommunityPartnerTierLike
): PartnerKind | null {
  // Treat MEDIA tiers as media partners for the logo and email program.
  if (tier.kind === 'MEDIA') return 'media';
  if (tier.price !== 0) return null;
  if (tier.kind != null && tier.kind !== 'LEVEL') return null;
  const name = tier.name.trim().toLowerCase();
  return (
    PARTNER_KINDS.find(
      (kind) => PARTNER_TIER_NAME[kind].toLowerCase() === name
    ) ?? null
  );
}

/** Free LEVEL tier named "Community Partner" (price 0). */
export function isCommunityPartnerTier(tier: CommunityPartnerTierLike): boolean {
  return partnerKindForTier(tier) === 'community';
}

/** Free LEVEL tier named "Media Partner" (price 0). */
export function isMediaPartnerTier(tier: CommunityPartnerTierLike): boolean {
  return partnerKindForTier(tier) === 'media';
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
  const free = stripRetiredPartnerGrantLines(meta.freeText);
  return free ? `${marker}\n${free}` : marker;
}

function stripRetiredPartnerGrantLines(notes: string | null | undefined): string {
  return (notes ?? '')
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed !== '' && !RETIRED_GRANT_LINE_RE.test(trimmed) && !RETIRED_PARTNER_LINE_RE.test(trimmed) && !RETIRED_SPONSOR_LINE_RE.test(trimmed);
    })
    .join('\n')
    .trim();
}

export function parseCommunityPartnerNotes(notes: string | null | undefined): {
  isCommunityPartner: boolean;
  affiliateOrgId: string | null;
  eventSponsorId: string | null;
  freeText: string;
} {
  const match = notes?.match(MARKER_LINE_RE) ?? null;
  if (!notes || !match) {
    return {
      isCommunityPartner: false,
      affiliateOrgId: null,
      eventSponsorId: null,
      freeText: (notes ?? '')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          return (
            trimmed !== '' &&
            !RETIRED_GRANT_LINE_RE.test(trimmed) &&
            !RETIRED_PARTNER_LINE_RE.test(trimmed) &&
            !RETIRED_SPONSOR_LINE_RE.test(trimmed)
          );
        })
        .join('\n')
        .trim(),
    };
  }
  const freeText = notes
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return (
        trimmed !== '' &&
            !MARKER_LINE_RE.test(trimmed) &&
            !RETIRED_GRANT_LINE_RE.test(trimmed) &&
            !RETIRED_PARTNER_LINE_RE.test(trimmed) &&
            !RETIRED_SPONSOR_LINE_RE.test(trimmed)
      );
    })
    .join('\n')
    .trim();
  return {
    isCommunityPartner: true,
    affiliateOrgId: match?.[1] ?? null,
    eventSponsorId: match?.[2] ?? null,
    freeText,
  };
}

export function isRetiredCommunityPartner(notes: string | null | undefined): boolean {
  return Boolean(notes?.split('\n').some((line) => RETIRED_PARTNER_LINE_RE.test(line.trim())));
}

/** Drop system retirement markers from organizer-supplied affiliate notes. */
export function stripRetiredCommunityPartnerNotes(
  notes: string | null | undefined,
): string | null {
  const stripped = stripRetiredPartnerGrantLines(notes)
    .split('\n')
    .filter((line) => !MARKER_LINE_RE.test(line.trim()) && !RETIRED_SPONSOR_LINE_RE.test(line.trim()))
    .join('\n')
    .trim();
  return stripped || null;
}

export function parseRetiredPartnerSponsorId(
  notes: string | null | undefined,
): string | null {
  return notes?.match(RETIRED_SPONSOR_LINE_RE)?.[1] ?? null;
}

export function withRetiredCommunityPartnerMarker(
  notes: string | null | undefined,
  sponsorId?: string | null,
): string {
  const parsed = parseCommunityPartnerNotes(notes);
  const grantIds = parseRetiredPartnerGrantIds(notes);
  const base = withRetiredPartnerGrantIds(parsed.freeText, grantIds);
  const marker = sponsorId
    ? `${RETIRED_COMMUNITY_PARTNER_MARKER}\n[cos:retiredPartnerSponsor sponsorId=${sponsorId}]`
    : RETIRED_COMMUNITY_PARTNER_MARKER;
  return base ? `${base}\n${marker}` : marker;
}

export function parseRetiredPartnerGrantIds(
  notes: string | null | undefined,
): string[] {
  const match = notes?.match(RETIRED_GRANT_LINE_RE);
  if (!match?.[1]) return [];
  return [...match[1].matchAll(/\s+reg=([^\s\]]+)/g)].map((part) => part[1]);
}

export function withRetiredPartnerGrantIds(
  notes: string | null | undefined,
  registrationIds: string[],
): string | null {
  const ids = [...new Set(registrationIds.filter(Boolean))];
  const parsed = parseCommunityPartnerNotes(notes);
  const grantLine =
    ids.length > 0 ? `[cos:retiredPartnerGrants ${ids.map((id) => `reg=${id}`).join(' ')}]` : '';
  const partner = parsed.isCommunityPartner
    ? encodeCommunityPartnerNotes({
        affiliateOrgId: parsed.affiliateOrgId,
        eventSponsorId: parsed.eventSponsorId,
        freeText: parsed.freeText,
      })
    : parsed.freeText;
  const combined = [partner, grantLine].filter(Boolean).join('\n');
  return combined || null;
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
  name: shortTextTrimmed,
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
