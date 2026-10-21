/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The cached public read for the announcement strip. Kept apart from the
 * write module so the MCP registry, which imports the writer, never pulls
 * `unstable_cache` into its load path.
 */

import { unstable_cache } from 'next/cache';
import { hasAnnouncementContent, type SiteAnnouncementView } from '@/lib/site-announcement';
import { SITE_ANNOUNCEMENT_CACHE_TAG, readSiteAnnouncement } from '@/lib/site-announcement-write';

/**
 * What the public shell renders: the view when it is enabled with text, else
 * null. A database error also yields null, so a failing read never takes the
 * public site down. Cached 60s; a save invalidates the tag.
 */
export const getPublicSiteAnnouncement = unstable_cache(
  async (): Promise<SiteAnnouncementView | null> => {
    try {
      const view = await readSiteAnnouncement();
      return hasAnnouncementContent(view) ? view : null;
    } catch {
      return null;
    }
  },
  ['site-announcement'],
  { tags: [SITE_ANNOUNCEMENT_CACHE_TAG], revalidate: 60 }
);
