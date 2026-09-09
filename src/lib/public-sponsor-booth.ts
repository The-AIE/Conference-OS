/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure public-booth view model. Intentionally excludes private sponsor-portal
 * fields (comp tickets, benefit statuses, registrations, clerkUserId).
 * Used by the public booth page and by a guard unit test.
 *
 * Logo URLs are resolved through #718's public sponsor-logo guard so DiceBear
 * geometric placeholders never reach the booth hero (same as the wall).
 */

import { resolvePublicSponsorLogoUrl } from "@/lib/sponsor-logo";

export type PublicBoothOffer = {
  id: string;
  title: string;
  description: string | null;
  url: string;
  ctaLabel: string;
};

export type PublicBoothAsset = {
  id: string;
  kind: "IMAGE" | "VIDEO" | "PDF" | "LINK" | string;
  title: string | null;
  url: string;
};

export type PublicSponsorBoothView = {
  eventSlug: string;
  eventName: string;
  eventSponsorId: string;
  companyName: string;
  /** Event-level logo override, else sponsor logo. */
  logoUrl: string | null;
  website: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  tierName: string;
  tierKind: "LEVEL" | "ORGANIZING" | string;
  boothNumber: string | null;
  /** Sponsor org description (fallback when no booth body). */
  description: string | null;
  headline: string | null;
  body: string | null;
  videoUrl: string | null;
  isPublished: boolean;
  offers: PublicBoothOffer[];
  assets: PublicBoothAsset[];
};

type SponsorSource = {
  companyName: string;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
};

type EventSponsorSource = {
  id: string;
  logoUrl: string | null;
  boothNumber: string | null;
  /** #1248 media-partner CTA (VirtualBoothOffer shape on EventSponsor). */
  ctaTitle?: string | null;
  ctaDescription?: string | null;
  ctaUrl?: string | null;
  ctaLabel?: string | null;
  event: { name: string; slug: string };
  sponsor: SponsorSource;
  tier: { name: string; kind: string };
  virtualBooth: {
    headline: string | null;
    body: string | null;
    videoUrl: string | null;
    isPublished: boolean;
    offers: Array<{
      id: string;
      title: string;
      description: string | null;
      url: string;
      ctaLabel: string;
    }>;
    assets: Array<{
      id: string;
      kind: string;
      title: string | null;
      url: string;
    }>;
  } | null;
};

/**
 * Project an EventSponsor (public-safe include) into a marketing booth view.
 * Never copies clerkUserId, benefitStatuses, compTickets, or registration data.
 */
export function toPublicSponsorBoothView(
  es: EventSponsorSource
): PublicSponsorBoothView {
  const vb = es.virtualBooth?.isPublished ? es.virtualBooth : null;
  const boothOffers = (vb?.offers ?? []).map((o) => ({
    id: o.id,
    title: o.title,
    description: o.description,
    url: o.url,
    ctaLabel: o.ctaLabel,
  }));
  // #1248: media-partner CTA on EventSponsor when no virtual-booth offers.
  if (
    boothOffers.length === 0 &&
    es.ctaUrl &&
    typeof es.ctaUrl === 'string' &&
    es.ctaUrl.trim()
  ) {
    boothOffers.push({
      id: `event-sponsor-cta-${es.id}`,
      title: (es.ctaTitle && es.ctaTitle.trim()) || es.sponsor.companyName,
      description: es.ctaDescription ?? null,
      url: es.ctaUrl.trim(),
      ctaLabel: (es.ctaLabel && es.ctaLabel.trim()) || 'Learn more',
    });
  }
  return {
    eventSlug: es.event.slug,
    eventName: es.event.name,
    eventSponsorId: es.id,
    companyName: es.sponsor.companyName,
    logoUrl: resolvePublicSponsorLogoUrl({
      logoUrl: es.logoUrl || es.sponsor.logoUrl,
      companyName: es.sponsor.companyName,
    }),
    website: es.sponsor.website,
    linkedinUrl: es.sponsor.linkedinUrl,
    xHandle: es.sponsor.xHandle,
    tierName: es.tier.name,
    tierKind: es.tier.kind,
    boothNumber: es.boothNumber,
    description: es.sponsor.description,
    headline: vb?.headline ?? null,
    body: vb?.body ?? null,
    videoUrl: vb?.videoUrl ?? null,
    isPublished: Boolean(vb) || Boolean(es.ctaUrl?.trim()),
    offers: boothOffers,
    assets: (vb?.assets ?? []).map((a) => ({
      id: a.id,
      kind: a.kind,
      title: a.title,
      url: a.url,
    })),
  };
}

/** Keys that must never appear on the public booth view model. */
export const PUBLIC_BOOTH_FORBIDDEN_KEYS = [
  "clerkUserId",
  "benefitStatuses",
  "benefitStatus",
  "compTickets",
  "SponsorCompTicket",
  "claimedByEmail",
  "claimedByRegistrationId",
  "registration",
  "registrations",
  "contactEmail",
  "contactPhone",
  "contactName",
  "stripePaymentId",
  "contractUrl",
  "notes",
  "paid",
] as const;

/**
 * Deep-key walk: return any forbidden keys found in a plain object tree.
 * Used by the public-booth isolation guard test.
 */
export function findForbiddenPublicBoothKeys(
  value: unknown,
  path = ""
): string[] {
  if (value == null || typeof value !== "object") return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, i) =>
      findForbiddenPublicBoothKeys(item, `${path}[${i}]`)
    );
  }
  const found: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const full = path ? `${path}.${key}` : key;
    if (
      (PUBLIC_BOOTH_FORBIDDEN_KEYS as readonly string[]).includes(key)
    ) {
      found.push(full);
    }
    found.push(...findForbiddenPublicBoothKeys(child, full));
  }
  return found;
}

/** YouTube / Vimeo embed helper for the public booth video section. */
export function toVideoEmbedUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname.includes("youtube.com") && u.searchParams.get("v")) {
      return `https://www.youtube-nocookie.com/embed/${u.searchParams.get("v")}`;
    }
    if (u.hostname === "youtu.be") {
      return `https://www.youtube-nocookie.com/embed${u.pathname}`;
    }
    if (u.hostname.includes("vimeo.com")) {
      return `https://player.vimeo.com/video${u.pathname}`;
    }
  } catch {
    return null;
  }
  return null;
}
