/**
 * @vitest-environment jsdom
 *
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { act, cleanup, render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  event: vi.fn(),
  org: vi.fn(),
  headers: new Headers(),
}));

vi.mock("next/script", () => ({
  default: ({
    id,
    children,
    src,
  }: {
    id?: string;
    src?: string;
    children?: ReactNode;
  }) => createElement("script", { id, src, "data-testid": `script-${id}` }, children),
}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => mocks.headers.get(name),
  }),
}));

vi.mock("next/navigation", () => ({
  useSelectedLayoutSegments: () => ["events", "demo"],
  usePathname: () => "/events/demo",
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: ReactNode;
  }) => createElement("a", { href, ...props }, children),
}));

vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock("@/lib/organization", () => ({ getOrganization: mocks.org }));
vi.mock("@/lib/event-theme-css", () => ({
  resolveEventThemeCss: vi.fn(() => ({ css: "", fontKey: "geist" })),
}));
vi.mock("@/components/demo-discovery", () => ({
  DemoOptInBanner: () => null,
  DemoRoleSelector: () => null,
}));
vi.mock("@/lib/nav-items-query", () => ({
  getEventFooterOverride: vi.fn(async () => null),
}));
vi.mock("@/lib/demo-mode-session-server", () => ({
  readDemoSessionCookies: vi.fn(async () => ({
    active: false,
    eventSlug: null,
  })),
}));
vi.mock("@/lib/logger", () => ({ logWarn: vi.fn() }));
vi.mock("@/lib/event-access-server", () => ({
  isEventAccessPath: vi.fn(async () => false),
  resolveEventAccessGate: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/components/space-background", () => ({
  SpaceBackground: () => null,
}));

import { MarketingConsentBanner } from "@/components/analytics/marketing-consent-banner";
import { MarketingTrackersProvider } from "@/components/analytics/marketing-trackers-context";
import EventPublicLayout, { generateMetadata } from "@/app/(public)/events/[eventSlug]/layout";
import {
  MARKETING_CONSENT_KEY,
  writeMarketingConsent,
} from "@/lib/marketing-consent";

const GA = "G-TEST1234";
const TRACKER_ENV = [
  "SITE_GA_MEASUREMENT_ID",
  "SITE_META_PIXEL_ID",
  "SITE_LINKEDIN_PARTNER_ID",
  "TRACKER_VENDORS",
  "VERCEL_ENV",
] as const;

function stubTrackerEnv(
  values: Partial<Record<(typeof TRACKER_ENV)[number], string>> = {},
): void {
  for (const name of TRACKER_ENV) vi.stubEnv(name, values[name] ?? "");
}

function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt_example",
    name: "Example Conf",
    logoUrl: null,
    xHandle: null,
    linkedinUrl: null,
    websiteUrl: null,
    demoMode: false,
    visibility: "PUBLIC",
    accessPasswordHash: null,
    themePrimaryColor: null,
    themeAccentColor: null,
    themeDarkBg: null,
    themeFont: null,
    themeButtonStyle: null,
    features: null,
    gaMeasurementId: null,
    metaPixelId: null,
    linkedinPartnerId: null,
    customHeadScripts: null,
    pageConfig: { logoUrl: null },
    ...overrides,
  };
}

async function renderEventLayout(overrides: Record<string, unknown> = {}) {
  mocks.event.mockResolvedValue(eventRow(overrides));
  mocks.org.mockResolvedValue({
    parentSiteUrl: "https://example.org",
    faviconUrl: null,
    name: "Example Conf",
  });
  const element = await EventPublicLayout({
    children: "Page body",
    params: Promise.resolve({ eventSlug: "example-conf" }),
  });
  // Compose the consent boundary supplied by the parent public layout.
  return render(createElement(MarketingTrackersProvider, null, element, createElement(MarketingConsentBanner)));
}

beforeEach(() => {
  mocks.headers = new Headers({ "x-nonce": "nonce-test" });
  window.localStorage.clear();
  writeMarketingConsent("denied");
  window.localStorage.removeItem(MARKETING_CONSENT_KEY);
  document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
  stubTrackerEnv();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("event layout consent when the only tracker is custom head", () => {
  it("renders the banner for a tracker only in customHeadScripts, and the script after consent", async () => {
    stubTrackerEnv({ TRACKER_VENDORS: "ga" });
    const view = await renderEventLayout({
      customHeadScripts: `<script src="https://www.googletagmanager.com/gtag/js?id=${GA}"></script>`,
    });
    expect(view.getAllByTestId("marketing-consent-banner")).toHaveLength(1);
    expect(view.getByTestId("cookie-preferences-button")).toBeTruthy();
    expect(view.container.querySelector("script")).toBeNull();
    expect(view.container.innerHTML).not.toContain("googletagmanager");

    act(() => writeMarketingConsent("granted"));
    expect(view.container.querySelector("script")?.getAttribute("src")).toContain(
      GA,
    );
  });

  it.each(["script.js", "speed-insights/script.js"])("holds Vercel %s custom-head instrumentation until consent (#529)", async (kind) => {
    const src = `https://va.vercel-scripts.com/v1/${kind}`;
    const view = await renderEventLayout({ customHeadScripts: `<script src="${src}"></script>` });
    expect(view.container.querySelector("script")).toBeNull();
    act(() => writeMarketingConsent("granted"));
    expect(view.container.querySelector("script")?.src).toBe(src);
    act(() => writeMarketingConsent("denied"));
    expect(view.container.querySelector("script")).toBeNull();
  });

  it("offers first-party consent even when no third-party tracker is held", async () => {
    stubTrackerEnv({ TRACKER_VENDORS: "ga" });
    const empty = await renderEventLayout();
    expect(empty.getAllByTestId("marketing-consent-banner")).toHaveLength(1);
    expect(empty.getByTestId("cookie-preferences-button")).toBeTruthy();
    expect(empty.container.querySelector("script")).toBeNull();
    empty.unmount();

    const immediateOnly = await renderEventLayout({
      customHeadScripts: '<script src="https://js.stripe.com/v3"></script>',
    });
    expect(immediateOnly.getAllByTestId("marketing-consent-banner")).toHaveLength(1);
    expect(
      immediateOnly.getByTestId("cookie-preferences-button"),
    ).toBeTruthy();
    expect(
      immediateOnly.container.querySelector("script")?.getAttribute("src"),
    ).toBe("https://js.stripe.com/v3");
  });
});

it('keeps theme and footer for ordinary public group registration (#528)', async () => {
  mocks.headers.set('x-pathname', '/events/example-conf/register/group');
  const view = await renderEventLayout();
  expect(view.container.querySelector('[data-event-theme]')).not.toBeNull();
  expect(view.getByRole('contentinfo')).toBeTruthy();
});
it('renders no event chrome or metadata for a verified limited capability (#528)', async () => {
  mocks.headers.set('x-event-shell', 'minimal'); mocks.headers.set('x-pathname', '/events/example-conf/register/group');
  mocks.event.mockClear();
  const view = await renderEventLayout({ customHeadScripts: '<meta name="private-marker" content="secret">' });
  expect(view.container.querySelector('[data-event-theme]')).toBeNull();
  expect(view.queryByRole('contentinfo')).toBeNull(); expect(view.container.innerHTML).not.toContain('private-marker');
  expect(await generateMetadata({ params: Promise.resolve({ eventSlug: 'example-conf' }) })).toEqual({ robots: { index: false, follow: false }, icons: {} }); expect(mocks.event).not.toHaveBeenCalled();
});
