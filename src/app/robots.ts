/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
