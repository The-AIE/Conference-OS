/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { MetadataRoute } from "next";
import { prisma } from "@/lib/db";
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
    // Published events and their public subpages
    const events = await prisma.event.findMany({
      where: {
        status: "PUBLISHED",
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
      ];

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
