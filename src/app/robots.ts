/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { MetadataRoute } from "next";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = resolvePublicAppOrigin();

  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/admin",
          "/organizer",
          "/dashboard",
          "/sign-in",
          "/sign-up",
          "/setup",
          "/setup-required",
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
