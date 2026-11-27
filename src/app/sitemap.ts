/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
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
    // `/events` is deliberately absent: it now 308s to `/` (#657), and listing
    // a redirect in a sitemap tells crawlers to index a URL that immediately
    // sends them elsewhere. The root entry above is the canonical listing.
  ];

  try {
    // Published and past events and their public subpages
    const events = await prisma.event.findMany({
      where: {
        // COMPLETED events are the public past-event archives (talks, speakers,
        // sponsors); they stay indexable.
        status: { in: ["PUBLISHED", "COMPLETED"] },
        // #116: private events are excluded from the sitemap (noindex + unlisted).
        OR: [{ visibility: null }, { visibility: "PUBLIC" }],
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
        // #662: only surface /faq when at least one published FaqItem exists,
        // matching the public page's isPublished filter (drafts stay private).
        _count: {
          select: {
            faqItems: { where: { isPublished: true } },
          },
        },
      },
    });

    const eventPages: MetadataRoute.Sitemap = events.flatMap((event) => {
      const custom = normalizeCustomDomain(event.customDomain);
      // Prefer custom-domain URLs when active (#3); keep platform path as well
      // so existing /events/{slug} links stay indexed until redirects harden.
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
    // eslint-disable-next-line no-console -- spy-tested (#1322)
    console.error(
      "[sitemap] Database query failed; returning static routes only."
    );
    return staticPages;
  }
}
