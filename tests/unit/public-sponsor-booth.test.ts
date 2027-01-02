/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findForbiddenPublicBoothKeys,
  PUBLIC_BOOTH_FORBIDDEN_KEYS,
  toPublicSponsorBoothView,
  toVideoEmbedUrl,
} from "@/lib/public-sponsor-booth";
import { buildContentSecurityPolicy } from "@/lib/security-headers";

const root = process.cwd();

function source(relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8");
}

const baseEs = {
  id: "es-1",
  logoUrl: null as string | null,
  boothNumber: "A12",
  event: { name: "Example Conf", slug: "example-conf-2026" },
  sponsor: {
    companyName: "Acme AI",
    website: "https://acme.example",
    logoUrl: "https://cdn.example/acme.png",
    description: "We build robots.",
    linkedinUrl: "https://linkedin.com/company/acme",
    xHandle: "@acme",
  },
  tier: { name: "Gold", kind: "LEVEL" },
  virtualBooth: {
    headline: "Meet Acme",
    body: "Stop by our booth.",
    videoUrl: "https://youtube.com/watch?v=dQw4w9WgXcQ",
    isPublished: true,
    offers: [
      {
        id: "o1",
        title: "White paper",
        description: "Free PDF",
        url: "https://acme.example/paper",
        ctaLabel: "Download",
      },
    ],
    assets: [
      {
        id: "a1",
        kind: "IMAGE",
        title: "Product",
        url: "https://cdn.example/product.png",
      },
    ],
  },
};

describe("toPublicSponsorBoothView", () => {
  it("projects only public marketing fields", () => {
    const view = toPublicSponsorBoothView(baseEs);

    expect(view.companyName).toBe("Acme AI");
    expect(view.logoUrl).toBe("https://cdn.example/acme.png");
    expect(view.tierName).toBe("Gold");
    expect(view.headline).toBe("Meet Acme");
    expect(view.offers).toHaveLength(1);
    expect(view.assets).toHaveLength(1);
    expect(view.isPublished).toBe(true);

    const forbidden = findForbiddenPublicBoothKeys(view);
    expect(forbidden).toEqual([]);
  });

  it("hides unpublished virtual booth content", () => {
    const view = toPublicSponsorBoothView({
      ...baseEs,
      virtualBooth: { ...baseEs.virtualBooth, isPublished: false },
    });
    expect(view.isPublished).toBe(false);
    expect(view.headline).toBeNull();
    expect(view.body).toBeNull();
    expect(view.videoUrl).toBeNull();
    expect(view.offers).toEqual([]);
    expect(view.assets).toEqual([]);
    // Sponsor-level public fields still surface.
    expect(view.description).toBe("We build robots.");
    expect(view.website).toBe("https://acme.example");
  });

  it("prefers event-level logo override", () => {
    const view = toPublicSponsorBoothView({
      ...baseEs,
      logoUrl: "https://cdn.example/event-logo.png",
    });
    expect(view.logoUrl).toBe("https://cdn.example/event-logo.png");
  });

  it("strips DiceBear placeholder logos (#718) and substitutes hand marks when known", () => {
    const dicebear =
      "https://api.dicebear.com/9.x/shapes/png?seed=Helios%20Dynamics";
    expect(
      toPublicSponsorBoothView({
        ...baseEs,
        logoUrl: dicebear,
        sponsor: {
          ...baseEs.sponsor,
          companyName: "Unknown Corp",
          logoUrl: dicebear,
        },
      }).logoUrl
    ).toBeNull();

    expect(
      toPublicSponsorBoothView({
        ...baseEs,
        logoUrl: dicebear,
        sponsor: {
          ...baseEs.sponsor,
          companyName: "Helios Dynamics",
          logoUrl: dicebear,
        },
      }).logoUrl
    ).toBe("/sponsors/space-jam/helios-dynamics.svg");
  });

  it("never includes private fields even if source had extra keys", () => {
    const dirty = {
      ...baseEs,
      // These must not leak into the view model.
      benefitStatuses: [{ id: "bs1", completed: true }],
      compTickets: [{ id: "ct1", status: "CLAIMED" }],
      sponsor: {
        ...baseEs.sponsor,
        clerkUserId: "user_secret",
        contactEmail: "secret@acme.example",
        contactName: "Secret Contact",
        contactPhone: "555-0100",
      },
      paid: true,
      stripePaymentId: "pi_secret",
      notes: "private note",
    } as unknown as typeof baseEs;

    const view = toPublicSponsorBoothView(dirty);
    const forbidden = findForbiddenPublicBoothKeys(view);
    expect(forbidden).toEqual([]);

    const json = JSON.stringify(view);
    for (const key of PUBLIC_BOOTH_FORBIDDEN_KEYS) {
      // Keys themselves must not appear as object property names in the view.
      // Contact values / payment ids must not appear either.
      if (key === "SponsorCompTicket") continue;
      expect(Object.prototype.hasOwnProperty.call(view, key)).toBe(false);
    }
    expect(json).not.toContain("user_secret");
    expect(json).not.toContain("secret@acme.example");
    expect(json).not.toContain("pi_secret");
    expect(json).not.toContain("private note");
    expect(json).not.toContain("CLAIMED");
    expect(json).not.toContain("benefitStatuses");
    expect(json).not.toContain("compTickets");
  });
});

describe("public booth page isolation guard", () => {
  const pageSrc = [
    source(
      "src/app/(public)/events/[eventSlug]/sponsors/[eventSponsorId]/page.tsx"
    ),
    source(
      "src/app/(public)/events/[eventSlug]/partners/[eventSponsorId]/page.tsx"
    ),
    source(
      "src/app/(public)/events/[eventSlug]/sponsors/[eventSponsorId]/sponsor-detail-view.tsx"
    ),
    source("src/lib/event-sponsor-rollout-read.ts"),
  ].join("\n");

  it("builds props via toPublicSponsorBoothView (public-safe projection)", () => {
    expect(pageSrc).toContain("toPublicSponsorBoothView");
    expect(pageSrc).toContain("PublicSponsorBooth");
  });

  it("does not query or reference private sponsor-portal models/fields", () => {
    expect(pageSrc).not.toMatch(/sponsorCompTicket/i);
    expect(pageSrc).not.toMatch(/compTickets/);
    expect(pageSrc).not.toMatch(/benefitStatus/i);
    expect(pageSrc).not.toMatch(/SponsorCompTicket/);
    expect(pageSrc).not.toMatch(/claimedByEmail/);
    expect(pageSrc).not.toMatch(/claimedByRegistrationId/);
    expect(pageSrc).not.toMatch(/clerkUserId/);
    expect(pageSrc).not.toMatch(/prisma\.registration/i);
    // Must not include the full sponsor row (contact/clerk fields).
    expect(pageSrc).toContain("select: {");
    expect(pageSrc).toContain("companyName: true");
    expect(pageSrc).not.toContain("contactEmail");
    expect(pageSrc).not.toContain("contactPhone");
  });

  it("does not import the private passes panel helper", () => {
    expect(pageSrc).not.toContain("sponsor-comp-passes");
    expect(pageSrc).not.toContain("shapeCompPasses");
    expect(pageSrc).not.toContain("passesPanel");
  });

  it("embeds booth video through toVideoEmbedUrl, not a hardcoded YouTube host", () => {
    expect(pageSrc).toContain("toVideoEmbedUrl");
    expect(pageSrc).not.toContain("youtube.com/embed");
  });
});

describe("toVideoEmbedUrl", () => {
  it("embeds YouTube watch and short links", () => {
    expect(toVideoEmbedUrl("https://www.youtube.com/watch?v=abc123")).toBe(
      "https://www.youtube-nocookie.com/embed/abc123"
    );
    expect(toVideoEmbedUrl("https://youtu.be/xyz789")).toBe(
      "https://www.youtube-nocookie.com/embed/xyz789"
    );
    expect(toVideoEmbedUrl("https://youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
    );
  });

  it("emits a frame-src origin already allowlisted by generated CSP", () => {
    const embed = toVideoEmbedUrl("https://www.youtube.com/watch?v=abc123")!;
    const origin = new URL(embed).origin;
    expect(origin).toBe("https://www.youtube-nocookie.com");
    const frameSources = buildContentSecurityPolicy({ nonce: "test-nonce" })
      .split(";")
      .find((entry) => entry.trim().startsWith("frame-src"))
      ?.trim()
      .split(/\s+/)
      .slice(1);
    expect(frameSources).toContain(origin);
    expect(frameSources).not.toContain("https://www.youtube.com");
  });

  it("embeds Vimeo paths", () => {
    expect(toVideoEmbedUrl("https://vimeo.com/123456")).toBe(
      "https://player.vimeo.com/video/123456"
    );
  });

  it("returns null for non-embeddable URLs", () => {
    expect(toVideoEmbedUrl("https://example.com/video.mp4")).toBeNull();
    expect(toVideoEmbedUrl("not-a-url")).toBeNull();
  });
});
