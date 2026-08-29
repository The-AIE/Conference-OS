/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignLandingView } from "@/app/(public)/events/[eventSlug]/c/[pageSlug]/campaign-landing-view";
import {
  buildCampaignRegisterHref,
  parseCampaignLandingSections,
} from "@/lib/campaign-landing-page";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  campaignFindUnique: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    campaignLandingPage: { findUnique: mocks.campaignFindUnique },
  },
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

const { default: CampaignLandingPublicPage } = await import(
  "@/app/(public)/events/[eventSlug]/c/[pageSlug]/page"
);

const populatedSections = parseCampaignLandingSections({
  hero: {
    headline: "Build with operators",
    subhead: "A day of shipping, not slides.",
    ctaLabel: "Register now",
  },
  proofStrip: { items: [{ label: "Attendees", value: "1,200" }] },
  valueProp: { headline: "Why this room", body: "Practitioners only." },
  faq: {
    items: [{ question: "Is it in person?", answer: "Yes, in Durham." }],
  },
  ctaBand: { headline: "Save your seat", ctaLabel: "Get tickets" },
});

describe("campaign landing public render (#979)", () => {
  it("documents the public campaign route in middleware", () => {
    const source = readFileSync(join(process.cwd(), "src/middleware.ts"), "utf8");
    expect(source).toContain("/events/:eventSlug/c/:pageSlug");
  });

  it("renders only populated sections and omits empty ones", () => {
    const html = renderToStaticMarkup(
      createElement(CampaignLandingView, {
        eventName: "All Things AI",
        eventSlug: "all-things-ai",
        title: "Operator track",
        audienceLabel: "For builders",
        sections: parseCampaignLandingSections({
          hero: { headline: "Come build" },
          valueProp: { body: "Hands-on sessions." },
          faq: { items: [] },
          proofStrip: { items: [] },
          ctaBand: {},
        }),
        registerHref:
          "/events/all-things-ai/register?utm_campaign=ops&gclid=abc",
      }),
    );

    expect(html).toContain('data-campaign-section="hero"');
    expect(html).toContain("Come build");
    expect(html).toContain('data-campaign-section="valueProp"');
    expect(html).toContain("Hands-on sessions.");
    expect(html).not.toContain('data-campaign-section="proofStrip"');
    expect(html).not.toContain('data-campaign-section="faq"');
    expect(html).not.toContain('data-campaign-section="ctaBand"');
    expect(html).not.toContain("FAQ");
  });

  it("passes current UTM and click params through register CTAs", () => {
    const registerHref = buildCampaignRegisterHref("all-things-ai", {
      utm_source: "google",
      utm_campaign: "ops-track",
      gclid: "Cjw123",
      fbclid: "IwAR456",
    });
    expect(registerHref).toBe(
      "/events/all-things-ai/register?utm_source=google&utm_campaign=ops-track&gclid=Cjw123&fbclid=IwAR456",
    );

    const html = renderToStaticMarkup(
      createElement(CampaignLandingView, {
        eventName: "All Things AI",
        eventSlug: "all-things-ai",
        title: "Operator track",
        audienceLabel: "For builders",
        sections: populatedSections,
        registerHref,
      }),
    );

    expect(html).toContain(
      "href=\"/events/all-things-ai/register?utm_source=google&amp;utm_campaign=ops-track&amp;gclid=Cjw123&amp;fbclid=IwAR456\"",
    );
    expect(
      html.match(/href="\/events\/all-things-ai\/register\?/g)?.length,
    ).toBeGreaterThanOrEqual(2);
    expect(html).toContain("gclid=Cjw123");
    expect(html).toContain("utm_campaign=ops-track");
  });
});

describe("campaign landing public route 404s (#979)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt_1",
      name: "All Things AI",
      slug: "all-things-ai",
    });
  });

  it("404s for a missing, draft, or archived page", async () => {
    mocks.campaignFindUnique.mockResolvedValue(null);
    await expect(
      CampaignLandingPublicPage({
        params: Promise.resolve({
          eventSlug: "all-things-ai",
          pageSlug: "missing",
        }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalled();

    mocks.notFound.mockClear();
    mocks.campaignFindUnique.mockResolvedValue({
      id: "p1",
      title: "Draft",
      audienceLabel: "",
      status: "DRAFT",
      sections: {},
    });
    await expect(
      CampaignLandingPublicPage({
        params: Promise.resolve({
          eventSlug: "all-things-ai",
          pageSlug: "draft",
        }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    mocks.notFound.mockClear();
    mocks.campaignFindUnique.mockResolvedValue({
      id: "p2",
      title: "Archived",
      audienceLabel: "",
      status: "ARCHIVED",
      sections: {},
    });
    await expect(
      CampaignLandingPublicPage({
        params: Promise.resolve({
          eventSlug: "all-things-ai",
          pageSlug: "old",
        }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("renders a published page", async () => {
    mocks.campaignFindUnique.mockResolvedValue({
      id: "p3",
      title: "Operator track",
      audienceLabel: "For builders",
      status: "PUBLISHED",
      sections: {
        hero: { headline: "Come build", ctaLabel: "Register now" },
      },
    });
    const result = await CampaignLandingPublicPage({
      params: Promise.resolve({
        eventSlug: "all-things-ai",
        pageSlug: "ops",
      }),
      searchParams: Promise.resolve({
        utm_campaign: "ops-track",
        gclid: "g-1",
      }),
    });
    const html = renderToStaticMarkup(result);
    expect(html).toContain("Come build");
    expect(html).toContain(
      "/events/all-things-ai/register?utm_campaign=ops-track&amp;gclid=g-1",
    );
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});
