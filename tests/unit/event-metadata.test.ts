/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
  },
}));

import { buildEventMetadata, eventSubpageMetadata } from "@/lib/event-metadata";
import { generateMetadata } from "@/app/(public)/events/[eventSlug]/page";

const PLATFORM_ORIGIN = "https://conference-os-ata.vercel.app";
const CUSTOM_DOMAIN = "events.example.com";

type MetadataEventRow = {
  name: string;
  slug: string;
  description: string | null;
  bannerUrl: string | null;
  logoUrl: string | null;
  startDate: Date | null;
  endDate: Date | null;
  websiteUrl: string | null;
  customDomain: string | null;
  venue: { city: string | null; state: string | null; name: string | null } | null;
  pageConfig: { heroImageUrl: string | null } | null;
};

function metadataEventRow(
  overrides: Partial<MetadataEventRow> = {}
): MetadataEventRow {
  return {
    name: "AI Space Jam",
    slug: "ai-space-jam",
    description: "Agents run the conference while humans keep judgment calls.",
    bannerUrl: null,
    logoUrl: null,
    startDate: new Date("2026-09-10T12:00:00.000Z"),
    endDate: new Date("2026-09-11T12:00:00.000Z"),
    websiteUrl: null,
    customDomain: null,
    venue: { city: "Durham", state: "NC", name: "Carolina Theatre" },
    pageConfig: { heroImageUrl: null },
    ...overrides,
  };
}

/**
 * Honour Prisma `select` so a missing `customDomain: true` actually drops the
 * field — a mock that always returns the whole row would hide the #2006 bug.
 */
function mockFindUniqueRow(row: MetadataEventRow) {
  mocks.eventFindUnique.mockImplementation(
    async (args: {
      where: { slug: string };
      select?: Record<string, unknown>;
    }) => {
      if (args.where.slug !== row.slug) return null;
      if (!args.select) return row;
      const picked: Record<string, unknown> = {};
      for (const [key, included] of Object.entries(args.select)) {
        if (included) {
          picked[key] = row[key as keyof MetadataEventRow];
        }
      }
      return picked;
    }
  );
}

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

    expect(metadata.title).toBe("Schedule — AI Space Jam");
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

  it("uses the custom domain origin for canonical and OG url when set (#2006)", () => {
    process.env.NEXT_PUBLIC_APP_URL = PLATFORM_ORIGIN;

    const metadata = buildEventMetadata({
      name: "AI Space Jam",
      slug: "ai-space-jam",
      description: "Agents run the conference while humans keep judgment calls.",
      customDomain: CUSTOM_DOMAIN,
    });

    expect(metadata.alternates?.canonical).toBe(`https://${CUSTOM_DOMAIN}`);
    expect(metadata.openGraph?.url).toBe(`https://${CUSTOM_DOMAIN}`);
    expect(String(metadata.alternates?.canonical)).not.toContain(
      "conference-os-ata.vercel.app"
    );
    expect(String(metadata.openGraph?.url)).not.toContain(
      "conference-os-ata.vercel.app"
    );
  });

  it("falls back to the platform origin when customDomain is null (#2006)", () => {
    process.env.NEXT_PUBLIC_APP_URL = PLATFORM_ORIGIN;

    const metadata = buildEventMetadata({
      name: "AI Space Jam",
      slug: "ai-space-jam",
      description: "Agents run the conference while humans keep judgment calls.",
      customDomain: null,
    });

    expect(metadata.alternates?.canonical).toBe(
      `${PLATFORM_ORIGIN}/events/ai-space-jam`
    );
    expect(metadata.openGraph?.url).toBe(
      `${PLATFORM_ORIGIN}/events/ai-space-jam`
    );
  });
});

describe("event page generateMetadata (#2006)", () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    mocks.eventFindUnique.mockReset();
    process.env.NEXT_PUBLIC_APP_URL = PLATFORM_ORIGIN;
  });

  afterEach(() => {
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it("selects customDomain and emits canonical/OG on that host", async () => {
    mockFindUniqueRow(metadataEventRow({ customDomain: CUSTOM_DOMAIN }));

    const metadata = await generateMetadata({
      params: Promise.resolve({ eventSlug: "ai-space-jam" }),
    });

    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: "ai-space-jam" },
        select: expect.objectContaining({ customDomain: true }),
      })
    );
    expect(metadata.alternates?.canonical).toBe(`https://${CUSTOM_DOMAIN}`);
    expect(metadata.openGraph?.url).toBe(`https://${CUSTOM_DOMAIN}`);
    expect(String(metadata.alternates?.canonical)).not.toContain(
      "conference-os-ata.vercel.app"
    );
  });

  it("falls back to the platform origin when customDomain is null", async () => {
    mockFindUniqueRow(metadataEventRow({ customDomain: null }));

    const metadata = await generateMetadata({
      params: Promise.resolve({ eventSlug: "ai-space-jam" }),
    });

    expect(metadata.alternates?.canonical).toBe(
      `${PLATFORM_ORIGIN}/events/ai-space-jam`
    );
    expect(metadata.openGraph?.url).toBe(
      `${PLATFORM_ORIGIN}/events/ai-space-jam`
    );
  });
});

describe("eventSubpageMetadata (#2186, #2187)", () => {
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = PLATFORM_ORIGIN;
  });
  afterEach(() => {
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
  });

  const event = { name: "AI Space Jam", slug: "ai-space-jam", bannerUrl: "/b.png" };

  it.each([
    ["Speakers", "/speakers"],
    ["FAQ", "/faq"],
    ["Sponsors", "/sponsors"],
    ["Venue", "/venue"],
    ["Save the date", "/save-the-date"],
    ["Register", "/register"],
    ["Call for Proposals", "/cfp"],
  ])("%s emits a self-referencing canonical, OG image and em-dash title", (section, sub) => {
    const m = eventSubpageMetadata(event, section, sub);
    expect(m.alternates?.canonical).toBe(`${PLATFORM_ORIGIN}/events/ai-space-jam${sub}`);
    expect(m.title).toBe(`${section} — AI Space Jam`);
    expect(m.openGraph?.images).toBeTruthy();
  });

  it("uses the custom domain for the canonical and keeps a page-specific description", () => {
    const m = eventSubpageMetadata(
      { ...event, customDomain: CUSTOM_DOMAIN },
      "Speakers",
      "/speakers",
      "Meet the speakers"
    );
    expect(m.alternates?.canonical).toBe(`https://${CUSTOM_DOMAIN}/speakers`);
    expect(m.description).toBe("Meet the speakers");
    expect(m.openGraph?.description).toBe("Meet the speakers");
  });
});
