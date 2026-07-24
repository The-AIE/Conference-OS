/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { MetadataRoute } from "next";
import { prisma } from "@/lib/db";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";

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
    {
      url: `${baseUrl}/events`,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 0.9,
    },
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
      },
    });

    const eventPages: MetadataRoute.Sitemap = events.flatMap((event) => {
      const pages: MetadataRoute.Sitemap = [
        {
          url: `${baseUrl}/events/${event.slug}`,
          lastModified: event.updatedAt,
          changeFrequency: "weekly",
          priority: 0.8,
        },
        {
          url: `${baseUrl}/events/${event.slug}/schedule`,
          lastModified: event.updatedAt,
          changeFrequency: "daily",
          priority: 0.7,
        },
        {
          url: `${baseUrl}/events/${event.slug}/speakers`,
          lastModified: event.updatedAt,
          changeFrequency: "weekly",
          priority: 0.7,
        },
      ];

      if (event.ticketSaleOpen) {
        pages.push({
          url: `${baseUrl}/events/${event.slug}/register`,
          lastModified: event.updatedAt,
          changeFrequency: "daily",
          priority: 0.8,
        });
      }

      if (event.cfpOpen) {
        pages.push({
          url: `${baseUrl}/events/${event.slug}/cfp`,
          lastModified: event.updatedAt,
          changeFrequency: "weekly",
          priority: 0.6,
        });
      }

      if (event.scholarshipOpen) {
        pages.push({
          url: `${baseUrl}/events/${event.slug}/scholarships`,
          lastModified: event.updatedAt,
          changeFrequency: "weekly",
          priority: 0.5,
        });
      }

      // Networking directory isn't built yet (parked per architecture-notes.md
      // Phase 0 recon) — no /networking route to list until it exists.

      return pages;
    });

    return [...staticPages, ...eventPages];
  } catch {
    console.error(
      "[sitemap] Database query failed; returning static routes only."
    );
    return staticPages;
  }
}
