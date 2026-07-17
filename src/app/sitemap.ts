import { MetadataRoute } from "next";
import { prisma } from "@/lib/db";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://conference-os.com";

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

  // Published events and their public subpages
  const events = await prisma.event.findMany({
    where: { status: "PUBLISHED" },
    select: {
      slug: true,
      updatedAt: true,
      cfpOpen: true,
      scholarshipOpen: true,
      ticketSaleOpen: true,
      networkingEnabled: true,
    },
  });

  const eventPages: MetadataRoute.Sitemap = events.flatMap((event) => {
    const pages: MetadataRoute.Sitemap = [
      {
        url: `${baseUrl}/${event.slug}`,
        lastModified: event.updatedAt,
        changeFrequency: "weekly",
        priority: 0.8,
      },
      {
        url: `${baseUrl}/${event.slug}/schedule`,
        lastModified: event.updatedAt,
        changeFrequency: "daily",
        priority: 0.7,
      },
      {
        url: `${baseUrl}/${event.slug}/speakers`,
        lastModified: event.updatedAt,
        changeFrequency: "weekly",
        priority: 0.7,
      },
    ];

    if (event.ticketSaleOpen) {
      pages.push({
        url: `${baseUrl}/${event.slug}/tickets`,
        lastModified: event.updatedAt,
        changeFrequency: "daily",
        priority: 0.8,
      });
    }

    if (event.cfpOpen) {
      pages.push({
        url: `${baseUrl}/${event.slug}/cfp`,
        lastModified: event.updatedAt,
        changeFrequency: "weekly",
        priority: 0.6,
      });
    }

    if (event.scholarshipOpen) {
      pages.push({
        url: `${baseUrl}/${event.slug}/scholarships`,
        lastModified: event.updatedAt,
        changeFrequency: "weekly",
        priority: 0.5,
      });
    }

    if (event.networkingEnabled) {
      pages.push({
        url: `${baseUrl}/${event.slug}/networking`,
        lastModified: event.updatedAt,
        changeFrequency: "daily",
        priority: 0.6,
      });
    }

    return pages;
  });

  return [...staticPages, ...eventPages];
}
