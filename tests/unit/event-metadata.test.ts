/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, describe, expect, it } from "vitest";
import { buildEventMetadata } from "@/lib/event-metadata";

describe("buildEventMetadata", () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  afterEach(() => {
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it("emits per-event OG/Twitter tags with image, url, and canonical", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";

    const metadata = buildEventMetadata({
      name: "AI Space Jam",
      slug: "ai-space-jam",
      description: "Agents run the conference while humans keep judgment calls.",
      bannerUrl: "https://cdn.example.com/banner.jpg",
      logoUrl: "/logo.png",
      startDate: new Date("2026-09-10T12:00:00.000Z"),
      endDate: new Date("2026-09-11T12:00:00.000Z"),
      venue: { city: "Durham", state: "NC", name: "Carolina Theatre" },
    });

    expect(metadata.title).toBe("AI Space Jam");
    expect(metadata.description).toContain("Agents run the conference");
    expect(metadata.description).toContain("Durham, NC");
    expect(metadata.alternates?.canonical).toBe(
      "https://app.example.com/events/ai-space-jam"
    );
    expect(metadata.openGraph?.url).toBe(
      "https://app.example.com/events/ai-space-jam"
    );
    expect(metadata.openGraph?.title).toBe("AI Space Jam");
    expect(metadata.openGraph?.images).toEqual([
      {
        url: "https://cdn.example.com/banner.jpg",
        alt: "AI Space Jam cover image",
      },
    ]);
    const twitter = metadata.twitter as { card?: string; images?: string[] };
    expect(twitter.card).toBe("summary_large_image");
    expect(twitter.images).toEqual(["https://cdn.example.com/banner.jpg"]);
  });

  it("prefers hero image and supports section suffixes for subpages", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";

    const metadata = buildEventMetadata(
      {
        name: "AI Space Jam",
        slug: "ai-space-jam",
        description: "Demo event",
        bannerUrl: "https://cdn.example.com/banner.jpg",
        heroImageUrl: "https://cdn.example.com/hero.webp",
      },
      { section: "Schedule", path: "/events/ai-space-jam/schedule" }
    );

    expect(metadata.title).toBe("Schedule · AI Space Jam");
    expect(metadata.alternates?.canonical).toBe(
      "https://app.example.com/events/ai-space-jam/schedule"
    );
    const images = metadata.openGraph?.images;
    const first = Array.isArray(images) ? images[0] : images;
    expect(first).toMatchObject({
      url: "https://cdn.example.com/hero.webp",
    });
  });

  it("falls back to summary card when no image is available", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    const metadata = buildEventMetadata({
      name: "Bare Event",
      slug: "bare",
      description: null,
    });
    const twitter = metadata.twitter as { card?: string };
    expect(twitter.card).toBe("summary");
    expect(metadata.openGraph?.images).toBeUndefined();
  });
});
