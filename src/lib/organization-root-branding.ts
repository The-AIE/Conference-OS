/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { unstable_cache } from "next/cache";
import { getOrganization } from "@/lib/organization";
import { isUsableFaviconSourceUrl } from "@/lib/event-favicon";

/** Branding fields the root layout needs from Organization (#746, #1162). */
export type OrgRootBranding = {
  parentSiteUrl?: string | null;
  faviconUrl: string | null;
  name: string | null;
  tagline: string | null;
  blurb: string | null;
};

const EMPTY_ORG_BRANDING: OrgRootBranding = {
  faviconUrl: null,
  name: null,
  tagline: null,
  blurb: null,
};

/**
 * Cached so root metadata does not force every page fully dynamic (#746).
 * Loads favicon + name/tagline/blurb in one round-trip; revalidated via the
 * existing `organization-favicon` tag on org save.
 */
export const getCachedOrgRootBranding = unstable_cache(
  async (): Promise<OrgRootBranding> => {
    try {
      const org = await getOrganization();
      if (!org) return EMPTY_ORG_BRANDING;

      const rawFavicon = org.faviconUrl?.trim() ?? null;
      const faviconUrl =
        rawFavicon && isUsableFaviconSourceUrl(rawFavicon) ? rawFavicon : null;
      const name = org.name?.trim() || null;
      const tagline = org.tagline?.trim() || null;
      const blurb = org.blurb?.trim() || null;

      return { faviconUrl, name, tagline, blurb, parentSiteUrl: org.parentSiteUrl ?? null };
    } catch {
      // DB down / missing table: degrade to product defaults, never 500.
      return EMPTY_ORG_BRANDING;
    }
  },
  ["organization-root-branding-v2"],
  { revalidate: 60, tags: ["organization-favicon"] }
);
