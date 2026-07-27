/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  handDesignedSponsorLogoPath,
  isPlaceholderSponsorLogoUrl,
  resolvePublicSponsorLogoUrl,
  sponsorLogoSlug,
} from "@/lib/sponsor-logo";

const DICEBEAR_SHAPES =
  "https://api.dicebear.com/9.x/shapes/png?seed=Helios%20Dynamics";
const DICEBEAR_BOTTTS =
  "https://api.dicebear.com/9.x/bottts/png?seed=Ada";
const REAL_CDN = "https://cdn.example.com/sponsors/acme.svg";
const LOCAL_HAND =
  "/sponsors/space-jam/helios-dynamics.svg";

describe("isPlaceholderSponsorLogoUrl", () => {
  it("treats empty / blank as placeholder (no-logo path)", () => {
    expect(isPlaceholderSponsorLogoUrl(null)).toBe(true);
    expect(isPlaceholderSponsorLogoUrl(undefined)).toBe(true);
    expect(isPlaceholderSponsorLogoUrl("")).toBe(true);
    expect(isPlaceholderSponsorLogoUrl("   ")).toBe(true);
  });

  it("maps a DiceBear shapes URL to the placeholder/no-logo path", () => {
    expect(isPlaceholderSponsorLogoUrl(DICEBEAR_SHAPES)).toBe(true);
  });

  it("treats any DiceBear host as a geometric placeholder for logos", () => {
    expect(isPlaceholderSponsorLogoUrl(DICEBEAR_BOTTTS)).toBe(true);
    expect(
      isPlaceholderSponsorLogoUrl(
        "https://api.dicebear.com/9.x/shapes/png?seed=x&size=112"
      )
    ).toBe(true);
  });

  it("treats protocol-relative and apex DiceBear hosts as placeholders", () => {
    expect(
      isPlaceholderSponsorLogoUrl("//api.dicebear.com/9.x/shapes/png?seed=x")
    ).toBe(true);
    expect(
      isPlaceholderSponsorLogoUrl("https://dicebear.com/9.x/shapes/png?seed=x")
    ).toBe(true);
  });

  it("leaves real uploaded and self-hosted logos alone", () => {
    expect(isPlaceholderSponsorLogoUrl(REAL_CDN)).toBe(false);
    expect(isPlaceholderSponsorLogoUrl(LOCAL_HAND)).toBe(false);
    expect(
      isPlaceholderSponsorLogoUrl("/sponsors/seed/openai.svg")
    ).toBe(false);
  });
});

describe("handDesignedSponsorLogoPath", () => {
  it("returns the Space Jam SVG path for known demo sponsors", () => {
    expect(handDesignedSponsorLogoPath("Helios Dynamics")).toBe(
      "/sponsors/space-jam/helios-dynamics.svg"
    );
    expect(handDesignedSponsorLogoPath("Mars Colonization Project")).toBe(
      "/sponsors/space-jam/mars-colonization-project.svg"
    );
    expect(
      handDesignedSponsorLogoPath("Andromeda Galaxy Chamber of Commerce")
    ).toBe(
      "/sponsors/space-jam/andromeda-galaxy-chamber-of-commerce.svg"
    );
  });

  it("returns null for unknown companies", () => {
    expect(handDesignedSponsorLogoPath("Acme Widgets Inc")).toBeNull();
    expect(handDesignedSponsorLogoPath(null)).toBeNull();
  });
});

describe("resolvePublicSponsorLogoUrl", () => {
  it("passes real logos through unchanged", () => {
    expect(
      resolvePublicSponsorLogoUrl({
        logoUrl: REAL_CDN,
        companyName: "Acme",
      })
    ).toBe(REAL_CDN);
    expect(
      resolvePublicSponsorLogoUrl({
        logoUrl: LOCAL_HAND,
        companyName: "Helios Dynamics",
      })
    ).toBe(LOCAL_HAND);
  });

  it("maps a DiceBear shapes URL to the no-logo path when no hand mark exists", () => {
    expect(
      resolvePublicSponsorLogoUrl({
        logoUrl: DICEBEAR_SHAPES,
        companyName: "Unknown Corp",
      })
    ).toBeNull();
  });

  it("substitutes a hand-designed mark when DiceBear data is stale for a known slug", () => {
    expect(
      resolvePublicSponsorLogoUrl({
        logoUrl: DICEBEAR_SHAPES,
        companyName: "Helios Dynamics",
      })
    ).toBe("/sponsors/space-jam/helios-dynamics.svg");
  });

  it("falls back to hand-designed mark when logoUrl is empty", () => {
    expect(
      resolvePublicSponsorLogoUrl({
        logoUrl: null,
        companyName: "Nova Foundry",
      })
    ).toBe("/sponsors/space-jam/nova-foundry.svg");
  });

  it("returns null for empty logo and unknown company (wordmark path)", () => {
    expect(
      resolvePublicSponsorLogoUrl({
        logoUrl: "",
        companyName: "Some Random Sponsor",
      })
    ).toBeNull();
  });
});

describe("sponsorLogoSlug", () => {
  it("slugifies company names the same way as seed assets", () => {
    expect(sponsorLogoSlug("Helios Dynamics")).toBe("helios-dynamics");
    expect(sponsorLogoSlug("The Europa Institute")).toBe(
      "the-europa-institute"
    );
    expect(sponsorLogoSlug("Orbital Freight Co")).toBe("orbital-freight-co");
  });
});

describe("demo seeds never write DiceBear sponsor logos (#718)", () => {
  const root = join(__dirname, "..", "..");

  it("AI Space Jam sponsorLogoUrl falls back to null, not shapes", () => {
    const src = readFileSync(join(root, "scripts/seed-ai-space-jam.ts"), "utf8");
    const fnStart = src.indexOf("function sponsorLogoUrl");
    expect(fnStart).toBeGreaterThan(-1);
    const fnBody = src.slice(fnStart, src.indexOf("\n}", fnStart) + 2);
    expect(fnBody).not.toMatch(/dicebear/i);
    expect(fnBody).toMatch(/return null/);
  });

  it("Orbital Summit sponsorLogoUrl never points at DiceBear", () => {
    const src = readFileSync(
      join(root, "scripts/seed-orbital-summit-2026.ts"),
      "utf8"
    );
    const fnStart = src.indexOf("function sponsorLogoUrl");
    expect(fnStart).toBeGreaterThan(-1);
    const fnBody = src.slice(fnStart, src.indexOf("\n}", fnStart) + 2);
    expect(fnBody).not.toMatch(/dicebear/i);
  });
});
