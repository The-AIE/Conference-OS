/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1162 — root layout metadata must reflect the tenant Organization, not
 * ConferenceOS product marketing, when an org row is present.
 *
 * Pure resolution is tested without mounting the full layout graph (fonts,
 * client chrome). generateMetadata is exercised with the same pure path plus
 * a mocked org cache load so defaults stay byte-stable when lookup fails.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganization: vi.fn(),
  resolvePublicAppOrigin: vi.fn(() => "https://example.com"),
  isUsableFaviconSourceUrl: vi.fn((url: string | null | undefined) => {
    const t = url?.trim() ?? "";
    return t.startsWith("http://") || t.startsWith("https://") || t.startsWith("/");
  }),
}));

vi.mock("next/font/google", () => {
  const font = () => ({ variable: "--font-mock", className: "font-mock" });
  return {
    Geist: font,
    Geist_Mono: font,
    JetBrains_Mono: font,
    Montserrat: font,
  };
});

vi.mock("next/cache", () => ({
  // Run the factory immediately — unit tests assert the lookup path, not TTL.
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

vi.mock("@/lib/organization", () => ({
  getOrganization: mocks.getOrganization,
}));

vi.mock("@/lib/public-app-url", () => ({
  resolvePublicAppOrigin: mocks.resolvePublicAppOrigin,
}));

vi.mock("@/lib/event-favicon", () => ({
  isUsableFaviconSourceUrl: mocks.isUsableFaviconSourceUrl,
}));

vi.mock("@/components/bug-reporter", () => ({ BugReporter: () => null }));
vi.mock("@/components/clerk-provider-wrapper", () => ({
  ClerkProviderWrapper: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/components/demo-discovery", () => ({
  SitewideDemoIndicator: () => null,
}));
vi.mock("@/components/test-mode-banner", () => ({ TestModeBanner: () => null }));
vi.mock("@/components/error-boundary", () => ({
  AppErrorBoundary: ({ children }: { children: unknown }) => children,
}));
vi.mock("@/components/pwa-register", () => ({ PwaRegister: () => null }));
vi.mock("@/components/sticky-countdown-bar", () => ({
  StickyCountdownBar: () => null,
}));
vi.mock("@/components/qa-walkthrough-panel", () => ({
  QaWalkthroughPanel: () => null,
}));
vi.mock("sonner", () => ({ Toaster: () => null }));

// CSS import in layout.tsx is irrelevant to metadata resolution.
vi.mock("../../src/app/globals.css", () => ({}));

import {
  generateMetadata,
  resolveRootMetadataCopy,
  ROOT_METADATA_DEFAULTS,
  type OrgRootBranding,
} from "../../src/app/layout";

const EMPTY: OrgRootBranding = {
  faviconUrl: null,
  name: null,
  tagline: null,
  blurb: null,
};

describe("resolveRootMetadataCopy (#1162)", () => {
  it("returns ConferenceOS product defaults when no organization branding is set", () => {
    const copy = resolveRootMetadataCopy(EMPTY);

    expect(copy.title).toBe(ROOT_METADATA_DEFAULTS.title);
    expect(copy.description).toBe(ROOT_METADATA_DEFAULTS.description);
    expect(copy.siteName).toBe(ROOT_METADATA_DEFAULTS.siteName);
    expect(copy.ogTitle).toBe(ROOT_METADATA_DEFAULTS.ogTitle);
    expect(copy.ogDescription).toBe(ROOT_METADATA_DEFAULTS.ogDescription);
    expect(copy.twitterTitle).toBe(ROOT_METADATA_DEFAULTS.ogTitle);
    expect(copy.twitterDescription).toBe(
      ROOT_METADATA_DEFAULTS.twitterDescription
    );
    expect(copy.applicationName).toBe("ConferenceOS");
    expect(copy.appleWebAppTitle).toBe("ConferenceOS");
  });

  it("uses organization name (+ tagline) for title / og / site_name and blurb for descriptions", () => {
    const copy = resolveRootMetadataCopy({
      faviconUrl: null,
      name: "All Things AI",
      tagline: "Durham's AI community conference",
      blurb: "A conference for builders shipping real AI in the enterprise.",
    });

    expect(copy.title).toBe(
      "All Things AI — Durham's AI community conference"
    );
    expect(copy.ogTitle).toBe(
      "All Things AI — Durham's AI community conference"
    );
    expect(copy.twitterTitle).toBe(
      "All Things AI — Durham's AI community conference"
    );
    expect(copy.siteName).toBe("All Things AI");
    expect(copy.applicationName).toBe("All Things AI");
    expect(copy.appleWebAppTitle).toBe("All Things AI");
    expect(copy.description).toBe(
      "A conference for builders shipping real AI in the enterprise."
    );
    expect(copy.ogDescription).toBe(
      "A conference for builders shipping real AI in the enterprise."
    );
    expect(copy.twitterDescription).toBe(
      "A conference for builders shipping real AI in the enterprise."
    );
  });

  it("falls back per-field when only the org name is set", () => {
    const copy = resolveRootMetadataCopy({
      faviconUrl: null,
      name: "All Things AI",
      tagline: null,
      blurb: null,
    });

    expect(copy.title).toBe("All Things AI");
    expect(copy.ogTitle).toBe("All Things AI");
    expect(copy.siteName).toBe("All Things AI");
    // Unset blurb keeps product description defaults.
    expect(copy.description).toBe(ROOT_METADATA_DEFAULTS.description);
    expect(copy.ogDescription).toBe(ROOT_METADATA_DEFAULTS.ogDescription);
    expect(copy.twitterDescription).toBe(
      ROOT_METADATA_DEFAULTS.twitterDescription
    );
  });
});

describe("generateMetadata (#1162)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolvePublicAppOrigin.mockReturnValue("https://example.com");
    mocks.isUsableFaviconSourceUrl.mockImplementation((url: string | null | undefined) => {
      const t = url?.trim() ?? "";
      return (
        t.startsWith("http://") ||
        t.startsWith("https://") ||
        t.startsWith("/")
      );
    });
  });

  it("reflects organization branding in title, description, and og:site_name", async () => {
    mocks.getOrganization.mockResolvedValue({
      name: "All Things AI",
      tagline: "The community conference",
      blurb: "Talks, workshops, and builders in Durham, NC.",
      faviconUrl: "https://cdn.example.com/ata-favicon.png",
    });

    const metadata = await generateMetadata();

    expect(metadata.title).toBe("All Things AI — The community conference");
    expect(metadata.description).toBe(
      "Talks, workshops, and builders in Durham, NC."
    );
    expect(metadata.openGraph?.siteName).toBe("All Things AI");
    expect(metadata.openGraph?.title).toBe(
      "All Things AI — The community conference"
    );
    expect(metadata.openGraph?.description).toBe(
      "Talks, workshops, and builders in Durham, NC."
    );
    expect(metadata.applicationName).toBe("All Things AI");
    expect(metadata.appleWebApp).toMatchObject({ title: "All Things AI" });
    expect(metadata.icons).toEqual({
      icon: [{ url: "/favicon.ico", sizes: "64x64", type: "image/x-icon" }, { url: "https://cdn.example.com/ata-favicon.png" }],
      apple: [{ url: "https://cdn.example.com/ata-favicon.png" }],
      shortcut: [{ url: "https://cdn.example.com/ata-favicon.png" }],
    });
  });

  it("returns unchanged ConferenceOS defaults when no organization is found", async () => {
    mocks.getOrganization.mockResolvedValue(null);

    const metadata = await generateMetadata();

    expect(metadata.title).toBe(ROOT_METADATA_DEFAULTS.title);
    expect(metadata.description).toBe(ROOT_METADATA_DEFAULTS.description);
    expect(metadata.applicationName).toBe("ConferenceOS");
    expect(metadata.appleWebApp).toMatchObject({ title: "ConferenceOS" });
    expect(metadata.openGraph).toMatchObject({
      type: "website",
      siteName: ROOT_METADATA_DEFAULTS.siteName,
      title: ROOT_METADATA_DEFAULTS.ogTitle,
      description: ROOT_METADATA_DEFAULTS.ogDescription,
    });
    expect(metadata.twitter).toMatchObject({
      card: "summary_large_image",
      title: ROOT_METADATA_DEFAULTS.ogTitle,
      description: ROOT_METADATA_DEFAULTS.twitterDescription,
    });
  });

  it("returns ConferenceOS defaults when the organization lookup fails", async () => {
    mocks.getOrganization.mockRejectedValue(new Error("db unavailable"));

    const metadata = await generateMetadata();

    expect(metadata.title).toBe(ROOT_METADATA_DEFAULTS.title);
    expect(metadata.description).toBe(ROOT_METADATA_DEFAULTS.description);
    expect(metadata.openGraph?.siteName).toBe(
      ROOT_METADATA_DEFAULTS.siteName
    );
    expect(metadata.openGraph?.title).toBe(ROOT_METADATA_DEFAULTS.ogTitle);
  });
});


describe('root favicon follows the organization favicon URL', () => {
  it.each([
    'https://allthingsai.org',
    'https://example.org',
  ])('uses that one URL for parent %s and does not expand a kit', async (parentSiteUrl) => {
    mocks.getOrganization.mockResolvedValue({
      name: 'Example Conf',
      parentSiteUrl,
      faviconUrl: '/brand/allthingsai-favicon.svg',
      tagline: null,
      blurb: null,
    });
    const { icons } = await generateMetadata();
    expect(icons).toEqual({
      icon: [
        { url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' },
        { url: '/brand/allthingsai-favicon.svg' },
      ],
      apple: [{ url: '/brand/allthingsai-favicon.svg' }],
      shortcut: [{ url: '/brand/allthingsai-favicon.svg' }],
    });
  });

  it('uses the product icons when the favicon URL is missing', async () => {
    mocks.getOrganization.mockResolvedValue({
      name: 'Example Conf',
      parentSiteUrl: 'https://allthingsai.org',
      faviconUrl: null,
      tagline: null,
      blurb: null,
    });
    const { icons } = await generateMetadata();
    expect(icons).toEqual({
      icon: [
        { url: '/favicon.ico', sizes: '64x64', type: 'image/x-icon' },
        { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
      apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
    });
  });
});
