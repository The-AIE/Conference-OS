/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as NextHeadersModule from "next/headers";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  requestHeaders: vi.fn(),
  requestCookies: vi.fn(),
}));

// Keep the real module; count request reads so a test can show that metadata
// is not derived from the request host (#87).
vi.mock("next/headers", async (importOriginal) => {
  const actual = await importOriginal<typeof NextHeadersModule>();
  return {
    ...actual,
    headers: () => {
      mocks.requestHeaders();
      return actual.headers();
    },
    cookies: () => {
      mocks.requestCookies();
      return actual.cookies();
    },
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
  },
}));

import { buildEventMetadata, eventSubpageMetadata } from "@/lib/event-metadata";
import { generateMetadata } from "@/app/(public)/events/[eventSlug]/page";
import { buildEventJsonLd } from "@/lib/json-ld";

const PLATFORM_ORIGIN = "https://app.example.org";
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
    venue: { city: "Example City", state: "EX", name: "Example Hall" },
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
      venue: { city: "Example City", state: "EX", name: "Example Hall" },
    });

    expect(metadata.title).toBe("AI Space Jam");
    expect(metadata.description).toContain("Agents run the conference");
    expect(metadata.description).toContain("Example City, EX");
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
      "app.example.org"
    );
    expect(String(metadata.openGraph?.url)).not.toContain(
      "app.example.org"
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
      "app.example.org"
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

/**
 * Issue #87 diagnosis. Every case sets or deletes all five inputs that the
 * platform-origin fallback reads, so no ambient process state reaches a result.
 */
describe("event home canonical, og:url and JSON-LD url (#87)", () => {
  const PUBLIC_HOST = "events.example.org";
  const ALIAS_HOST = "project-abc123.platform-alias.example";
  const DEPLOYMENT_HOST = "project-abc123-9f8e7d.platform-alias.example";

  type FiveInputs = {
    NEXT_PUBLIC_APP_URL: string | undefined;
    VERCEL_PROJECT_PRODUCTION_URL: string | undefined;
    VERCEL_URL: string | undefined;
    VERCEL_ENV: string | undefined;
    NODE_ENV: string | undefined;
  };

  /** Set each input, or delete it when its value is undefined. */
  function stubFiveInputs(inputs: FiveInputs) {
    for (const [key, value] of Object.entries(inputs)) {
      vi.stubEnv(key, value);
    }
  }

  /** The three URLs the event home emits, built the way the page builds them. */
  async function emittedUrls(row: MetadataEventRow) {
    mockFindUniqueRow(row);
    const metadata = await generateMetadata({
      params: Promise.resolve({ eventSlug: row.slug }),
    });
    const canonical = metadata.alternates?.canonical;
    const jsonLd = buildEventJsonLd(
      {
        name: row.name,
        startDate: row.startDate ?? "",
        endDate: row.endDate,
        status: "PUBLISHED",
        venue: row.venue,
        organizer: null,
      },
      typeof canonical === "string" ? canonical : ""
    );
    return {
      canonical,
      ogUrl: metadata.openGraph?.url,
      jsonLdUrl: jsonLd?.url,
    };
  }

  beforeEach(() => {
    mocks.eventFindUnique.mockReset();
    mocks.requestHeaders.mockReset();
    mocks.requestCookies.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Reproduction of #87, marked it.fails: the assertion states the correct
  // behavior and fails today. When the fix lands this test starts failing as
  // "expected to fail"; change it.fails back to it. The row has no customDomain;
  // the operator configured the public host with a path after it. Host routing
  // serves the site on that host, and metadata emits the alias.
  it.fails("reproduction: emits the configured public host, not the alias", async () => {
    stubFiveInputs({
      NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}/events/ai-space-jam`,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    });

    const urls = await emittedUrls(metadataEventRow({ customDomain: null }));

    expect(urls).toEqual({
      canonical: `https://${PUBLIC_HOST}/events/ai-space-jam`,
      ogUrl: `https://${PUBLIC_HOST}/events/ai-space-jam`,
      jsonLdUrl: `https://${PUBLIC_HOST}/events/ai-space-jam`,
    });
  });

  // Control: the same row and the same four other inputs. Only the shape of
  // NEXT_PUBLIC_APP_URL differs from the reproduction, and the output is right.
  it("control: a bare configured origin is emitted for the same row", async () => {
    stubFiveInputs({
      NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}`,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    });

    const urls = await emittedUrls(metadataEventRow({ customDomain: null }));

    expect(urls).toEqual({
      canonical: `https://${PUBLIC_HOST}/events/ai-space-jam`,
      ogUrl: `https://${PUBLIC_HOST}/events/ai-space-jam`,
      jsonLdUrl: `https://${PUBLIC_HOST}/events/ai-space-jam`,
    });
  });

  // Control: a row with customDomain never emits a platform host, whatever
  // the five inputs say. A missing per-event lookup is not the mechanism.
  it.each<[string, FiveInputs]>([
    [
      "production with only platform hosts",
      {
        NEXT_PUBLIC_APP_URL: undefined,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
    ],
    [
      "preview with only platform hosts",
      {
        NEXT_PUBLIC_APP_URL: undefined,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      },
    ],
    [
      "the alias configured as the public origin",
      {
        NEXT_PUBLIC_APP_URL: `https://${ALIAS_HOST}`,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
    ],
    [
      "the malformed configured origin of the reproduction",
      {
        NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}/events/ai-space-jam`,
        VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
        VERCEL_URL: DEPLOYMENT_HOST,
        VERCEL_ENV: "production",
        NODE_ENV: "production",
      },
    ],
  ])("control: customDomain wins in %s", async (_label, inputs) => {
    stubFiveInputs(inputs);

    const urls = await emittedUrls(
      metadataEventRow({ customDomain: PUBLIC_HOST })
    );

    expect(urls).toEqual({
      canonical: `https://${PUBLIC_HOST}`,
      ogUrl: `https://${PUBLIC_HOST}`,
      jsonLdUrl: `https://${PUBLIC_HOST}`,
    });
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ customDomain: true }),
      })
    );
  });

  // Control: the alias is the documented result when nothing public is
  // configured. This is the configuration branch, not a code defect.
  it("control: with no configured origin and no customDomain the fallback is the production host", async () => {
    stubFiveInputs({
      NEXT_PUBLIC_APP_URL: undefined,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    });

    const urls = await emittedUrls(metadataEventRow({ customDomain: null }));

    expect(urls).toEqual({
      canonical: `https://${ALIAS_HOST}/events/ai-space-jam`,
      ogUrl: `https://${ALIAS_HOST}/events/ai-space-jam`,
      jsonLdUrl: `https://${ALIAS_HOST}/events/ai-space-jam`,
    });
  });

  // Control: metadata generation reads no request header or cookie, so the
  // request host cannot be where the alias comes from.
  it("control: generateMetadata does not read the request", async () => {
    stubFiveInputs({
      NEXT_PUBLIC_APP_URL: `https://${PUBLIC_HOST}/events/ai-space-jam`,
      VERCEL_PROJECT_PRODUCTION_URL: ALIAS_HOST,
      VERCEL_URL: DEPLOYMENT_HOST,
      VERCEL_ENV: "production",
      NODE_ENV: "production",
    });

    const urls = await emittedUrls(metadataEventRow({ customDomain: null }));

    expect(urls.canonical).toEqual(expect.any(String));
    expect(mocks.requestHeaders).not.toHaveBeenCalled();
    expect(mocks.requestCookies).not.toHaveBeenCalled();
  });
});
