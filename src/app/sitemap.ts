/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { publicEventListingWhere } from '@/lib/public-event-listing';

import type { MetadataRoute } from "next";
import { prisma } from "@/lib/db";
import { isSchedulePublished } from "@/lib/schedule-visibility";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";
import {
  eventPublicOrigin,
  normalizeCustomDomain,
} from "@/lib/custom-domain-core";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = resolvePublicAppOrigin();

  // Static pages
  const staticPages: MetadataRoute.Sitemap = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 1.0,
    },
    // Omit /events because its 308 redirect points to the canonical root listing. Sitemaps should
    // advertise the destination directly.
  ];

  try {
    // Published and past events and their public subpages
    const events = await prisma.event.findMany({
      where: {
        // COMPLETED events are the public past-event archives (talks, speakers,
        // sponsors); they stay indexable.
        status: { in: ["PUBLISHED", "COMPLETED"] },
        // Exclude private events from the public sitemap to preserve their unlisted status.
        ...publicEventListingWhere(),
      },
      select: {
        slug: true,
        updatedAt: true,
        cfpOpen: true,
        scholarshipOpen: true,
        ticketSaleOpen: true,
        customDomain: true,
        status: true,
        scheduleStatus: true,
        justificationConfig: { select: { enabled: true } },
        // Include /faq only when published FAQ items exist, matching the public page's filter and keeping
        // drafts private.
        _count: {
          select: {
            faqItems: { where: { isPublished: true } },
          },
        },
      },
    });

    const eventPages: MetadataRoute.Sitemap = events.flatMap((event) => {
      const custom = normalizeCustomDomain(event.customDomain);
      // Prefer an active custom domain while retaining platform paths so existing /events/{slug} links
      // remain indexed until redirects replace them.
      const origins = custom
        ? [eventPublicOrigin(custom), baseUrl]
        : [baseUrl];

      const pathSuffixes: Array<{
        path: string;
        changeFrequency: MetadataRoute.Sitemap[0]["changeFrequency"];
        priority: number;
      }> = [
        { path: "", changeFrequency: "weekly", priority: 0.8 },
        { path: "/schedule", changeFrequency: "daily", priority: 0.7 },
        { path: "/speakers", changeFrequency: "weekly", priority: 0.7 },
        // Public informational pages that render for every published event
        // and carry no noindex or off-page canonical.
        { path: "/tracks", changeFrequency: "weekly", priority: 0.6 },
        { path: "/venue", changeFrequency: "monthly", priority: 0.6 },
        { path: "/sponsors", changeFrequency: "weekly", priority: 0.6 },
        { path: "/sponsors/prospectus", changeFrequency: "monthly", priority: 0.5 },
        { path: "/partners", changeFrequency: "monthly", priority: 0.4 },
        { path: "/get-involved", changeFrequency: "monthly", priority: 0.5 },
        { path: "/speak", changeFrequency: "monthly", priority: 0.5 },
        { path: "/volunteers", changeFrequency: "monthly", priority: 0.4 },
        { path: "/offsite", changeFrequency: "weekly", priority: 0.4 },
        { path: "/policies", changeFrequency: "monthly", priority: 0.3 },
      ];

      // These pages call notFound() unless their condition holds, so list them
      // only then (the sitemap must never emit a 404).
      if (event.justificationConfig?.enabled) {
        pathSuffixes.push({
          path: "/convince-your-boss",
          changeFrequency: "monthly",
          priority: 0.5,
        });
      }
      if (
        event.status === "COMPLETED" &&
        isSchedulePublished(event.scheduleStatus)
      ) {
        pathSuffixes.push({
          path: "/recap",
          changeFrequency: "weekly",
          priority: 0.4,
        });
      }
      if (event.status !== "COMPLETED") {
        pathSuffixes.push({
          path: "/save-the-date",
          changeFrequency: "monthly",
          priority: 0.4,
        });
      }

      if (event.ticketSaleOpen) {
        pathSuffixes.push({
          path: "/register",
          changeFrequency: "daily",
          priority: 0.8,
        });
      }
      if (event.cfpOpen) {
        pathSuffixes.push({
          path: "/cfp",
          changeFrequency: "weekly",
          priority: 0.6,
        });
      }
      if (event.scholarshipOpen) {
        pathSuffixes.push({
          path: "/scholarships",
          changeFrequency: "weekly",
          priority: 0.5,
        });
      }
      if (event._count.faqItems > 0) {
        pathSuffixes.push({
          path: "/faq",
          changeFrequency: "weekly",
          priority: 0.6,
        });
      }

      const pages: MetadataRoute.Sitemap = [];
      for (const origin of origins) {
        const isCustom = custom != null && origin === eventPublicOrigin(custom);
        for (const entry of pathSuffixes) {
          const url = isCustom
            ? `${origin}${entry.path || ""}` || origin
            : `${origin}/events/${event.slug}${entry.path}`;
          pages.push({
            url: url === origin || url === `${origin}/` ? origin : url,
            lastModified: event.updatedAt,
            changeFrequency: entry.changeFrequency,
            priority: entry.priority,
          });
        }
      }

      return pages;
    });

    return [...staticPages, ...eventPages];
  } catch {
    // eslint-disable-next-line no-console -- the failure log is asserted by tests.
    console.error(
      "[sitemap] Database query failed; returning static routes only."
    );
    return staticPages;
  }
}
