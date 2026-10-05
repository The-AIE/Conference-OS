/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it } from "vitest";
import robots from "@/app/robots";

describe("robots.txt", () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  afterEach(() => {
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it("disallows organizer and dashboard and uses a resolvable sitemap host", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    const result = robots();
    const rule = Array.isArray(result.rules) ? result.rules[0] : result.rules;

    expect(rule.disallow).toEqual(
      expect.arrayContaining([
        "/admin",
        "/organizer",
        "/dashboard",
        "/sign-in",
        "/sign-up",
        "/setup",
        "/setup-required",
      ])
    );

    expect(result.sitemap).toBeDefined();
    const sitemap = Array.isArray(result.sitemap)
      ? result.sitemap[0]
      : result.sitemap;
    expect(sitemap).toMatch(/^https?:\/\//);
    expect(sitemap).not.toContain("conference-os.com");
    expect(sitemap).toMatch(/\/sitemap\.xml$/);
  });

  it("derives sitemap from NEXT_PUBLIC_APP_URL when set", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://events.example.org";
    const result = robots();
    expect(result.sitemap).toBe("https://events.example.org/sitemap.xml");
  });
});
