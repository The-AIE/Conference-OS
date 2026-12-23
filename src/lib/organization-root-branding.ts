/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { unstable_cache } from "next/cache";
import { getOrganization } from "@/lib/organization";
import { isUsableFaviconSourceUrl } from "@/lib/event-favicon";

/** Select the organization branding fields required by root-layout metadata. */
export type OrgRootBranding = {
  parentSiteUrl?: string | null;
  faviconUrl: string | null;
  name: string | null;
  tagline: string | null;
  blurb: string | null;
  /** Free-text Organization.location. Null when unset. */
  location?: string | null;
};

const EMPTY_ORG_BRANDING: OrgRootBranding = {
  faviconUrl: null,
  name: null,
  tagline: null,
  blurb: null,
  location: null,
};

/**
 * Tag for {@link getCachedOrgRootBranding}. Organization saves and the site
 * footer MCP write both invalidate this so blurb and location do not stay
 * cached for the 60s TTL.
 */
export const ORG_ROOT_BRANDING_CACHE_TAG = "organization-favicon";

/**
 * Cache the root branding query so metadata does not force every page dynamic, and invalidate it
 * through ORG_ROOT_BRANDING_CACHE_TAG after organization saves.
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
      const location = org.location?.trim() || null;

      return {
        faviconUrl,
        name,
        tagline,
        blurb,
        location,
        parentSiteUrl: org.parentSiteUrl ?? null,
      };
    } catch {
      // DB down / missing table: degrade to product defaults, never 500.
      return EMPTY_ORG_BRANDING;
    }
  },
  ["organization-root-branding-v3"],
  { revalidate: 60, tags: [ORG_ROOT_BRANDING_CACHE_TAG] }
);
