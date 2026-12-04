/**
 * @vitest-environment jsdom
 *
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createRequire } from "node:module";
import { act, cleanup, fireEvent, render as renderComponent, screen } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  Children,
  Fragment,
  createElement,
  isValidElement,
  type ComponentType,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    get: (name: string) => {
      if (name === "x-pathname" || name === "x-invoke-path" || name === "next-url") return "/";
      if (name === "x-nonce") return "nonce-test";
      return null;
    },
  }),
}));

const navigation = vi.hoisted(() => ({ path: "/", route: "/" }));
vi.mock("next/navigation", () => ({
  useSelectedLayoutSegments: () => navigation.route.split("/").filter(Boolean),
  useParams: () => ({}),
  usePathname: () => navigation.path,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/components/clerk-provider-wrapper", () => ({
  ConditionalUserButton: () => createElement("a", { href: "/sign-in" }, "Sign in"),
}));
vi.mock("@/components/contextual-help-panel", () => ({
  ContextualHelpPanel: () => null,
}));
vi.mock("@/components/search-form", () => ({
  SearchForm: () => createElement("div", { "data-testid": "search-form" }),
}));
vi.mock("@/components/search-toggle", () => ({
  SearchToggle: () => createElement("div"),
}));
vi.mock("@/components/analytics-tracker", () => ({ AnalyticsTracker: () => null }));
vi.mock("@/components/space-background", () => ({ SpaceBackground: () => null }));
vi.mock("lucide-react", () => ({
  Menu: (props: object) => createElement("svg", props),
  X: (props: object) => createElement("svg", props),
  ChevronDown: (props: object) => createElement("svg", props),
  Mail: (props: object) => createElement("svg", props),
  BellPlus: (props: object) => createElement("svg", props),
}));

const brandMocks = vi.hoisted(() => ({
  getPublicBrand: vi.fn(),
  loadHomepageCampaignState: vi.fn(async () => null),
  getPublicSiteAnnouncement: vi.fn(async () => null),
}));

vi.mock("@/lib/public-brand", () => ({
  eventSlugFromPathname: (pathname: string) =>
    /^\/events\/([^/]+)/.exec(pathname)?.[1] ?? "",
  emptyPublicBrand: (eventSlug: string) => ({ eventSlug }),
  getPublicBrand: brandMocks.getPublicBrand,
  getPublicFamilyNav: async () => null,
}));
vi.mock("@/lib/homepage-campaign-server", () => ({
  loadHomepageCampaignState: brandMocks.loadHomepageCampaignState,
}));
vi.mock("@/lib/nav-items-query", () => ({
  getSiteFooterOverride: async () => null,
  getSiteFooterLegalLinks: async () => [],
  getSiteFooterLegalOverride: async () => null,
}));
vi.mock("@/lib/site-announcement-public", () => ({
  getPublicSiteAnnouncement: () => brandMocks.getPublicSiteAnnouncement(),
}));
vi.mock("@/lib/organization-root-branding", () => ({
  getCachedOrgRootBranding: async () => ({
    faviconUrl: null,
    name: null,
    tagline: null,
    blurb: null,
    location: null,
  }),
}));

import PublicLayout from "@/app/(public)/layout";
import { MarketingTrackersProvider } from "@/components/analytics/marketing-trackers-context";
import { mapCustomDomainPath } from "@/lib/custom-domain-core";
import { ConsentGatedMarkup, ConsentGatedSnippets } from "@/components/analytics/consent-gated-snippets";
import { CookiePreferencesButton } from "@/components/analytics/cookie-preferences-button";
import { MarketingConsentBanner } from "@/components/analytics/marketing-consent-banner";
import { publicAnalyticsInputForEvent } from "@/components/analytics/site-analytics";
import {
  buildPublicAnalyticsPlan,
  isMarketingSnippet,
} from "@/lib/analytics-tags";
import {
  MARKETING_CONSENT_KEY,
  parseMarketingConsent,
  readMarketingConsent,
  writeMarketingConsent,
  subscribeMarketingConsent,
} from "@/lib/marketing-consent";
import { configuredTrackerVendors, splitCustomHeadByConsent } from "@/lib/tracker-hosts";
import { DEFAULT_VISUAL_TEMPLATE } from "@/lib/visual-templates";

const GA = "G-TEST1234";
const render = (ui: ReactNode) => renderComponent(ui, { wrapper: MarketingTrackersProvider });
const PIXEL = "123456789012";
const LINKEDIN = "1234567";
const TRACKER_ENV = [
  "SITE_GA_MEASUREMENT_ID",
  "SITE_META_PIXEL_ID",
  "SITE_LINKEDIN_PARTNER_ID",
  "TRACKER_VENDORS",
  "VERCEL_ENV",
] as const;

function stubTrackerEnv(values: Partial<Record<(typeof TRACKER_ENV)[number], string>> = {}): void {
  for (const name of TRACKER_ENV) vi.stubEnv(name, values[name] ?? "");
}

function expectNoTracker(container: HTMLElement): void {
  const html = container.innerHTML;
  expect(container.querySelector("script")).toBeNull();
  for (const marker of ["googletagmanager", "google-analytics", "fbevents", "fbq(", "gtag(", "licdn", "lintrk"]) {
    expect(html, marker).not.toContain(marker);
  }
}

async function renderPublicLayout(): Promise<ReturnType<typeof render>> {
  brandMocks.getPublicBrand.mockResolvedValue({
    eventSlug: "",
    name: "Example Conf",
    logoUrl: null,
    registerCta: null,
    externalTicketUrl: null,
    showRegisterCta: false,
    cfpOpen: false,
    visualTemplate: DEFAULT_VISUAL_TEMPLATE,
  });
  const layout = await PublicLayout({ children: "Page body" });
  const kids = Children.toArray(
    (layout as { props: { children?: ReactNode } }).props.children,
  );
  const resolved = await Promise.all(
    kids.map(async (kid) => {
      if (!isValidElement(kid) || typeof kid.type !== "function" || kid.type.constructor.name !== "AsyncFunction") return kid;
      const out = (kid.type as (props: unknown) => unknown)(kid.props);
      return out instanceof Promise ? await out : out;
    }),
  );
  const props = {
    ...(layout as { props: Record<string, unknown> }).props,
    children: resolved,
  };
  if (!isValidElement(layout) || typeof layout.type !== "function") {
    throw new Error("public layout did not return a component element");
  }
  return render(
    createElement(layout.type as ComponentType<Record<string, unknown>>, props),
  );
}

beforeEach(() => {
  navigation.path = "/";
  navigation.route = "/";
  window.localStorage.clear();
  writeMarketingConsent("denied");
  window.localStorage.removeItem(MARKETING_CONSENT_KEY);
  document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
  stubTrackerEnv();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("marketing consent store", () => {
  it.each(["%67ranted", "granted%20", "granted; __Host-cos_consent=denied", "denied; __Host-cos_consent=granted", "granted; __Host-cos_consent", '"granted"'])('rejects ambiguous raw browser consent %s (#529)', (value) => {
    vi.spyOn(document, "cookie", "get").mockReturnValue(`__Host-cos_consent=${value}`);
    expect(readMarketingConsent()).not.toBe("granted");
  });

  it("notifies for repeated choices even within the same millisecond (#529)", () => {
    vi.spyOn(Date, "now").mockReturnValue(1000);
    window.localStorage.setItem(MARKETING_CONSENT_KEY, "granted");
    writeMarketingConsent("granted");
    expect(window.localStorage.getItem(MARKETING_CONSENT_KEY)).toBe("granted:1000");
    writeMarketingConsent("granted");
    expect(window.localStorage.getItem(MARKETING_CONSENT_KEY)).toBe("granted:1001");
  });

  it("receives cross-tab broadcasts and reads the cookie instead of the message (#529)", () => {
    const channels = new Set<EventTarget>();
    class Channel extends EventTarget {
      constructor() { super(); channels.add(this); }
      postMessage(data: string) { for (const peer of channels) if (peer !== this) peer.dispatchEvent(new MessageEvent("message", { data })); }
      close() { channels.delete(this); }
    }
    vi.stubGlobal("BroadcastChannel", Channel);
    const view = render(createElement(MarketingConsentBanner));
    const peer = new Channel();
    document.cookie = "__Host-cos_consent=granted; Secure; Path=/";
    act(() => peer.postMessage("denied"));
    expect(screen.queryByTestId("marketing-consent-banner")).toBeNull();
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    act(() => peer.postMessage("granted"));
    expect(screen.getByTestId("marketing-consent-banner")).toBeTruthy();
    view.unmount(); peer.close();
    expect(channels.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it("ignores legacy domain/path choices without deleting another site's preference (#529)", () => {
    document.cookie = "marketing-consent=granted; Path=/";
    expect(readMarketingConsent()).toBeNull();
    const writes = vi.spyOn(document, "cookie", "set");
    writeMarketingConsent("denied");
    expect(readMarketingConsent()).toBe("denied");
    expect(document.cookie).toContain("marketing-consent=granted");
    expect(writes.mock.calls.every(([value]) => !value.includes("Domain="))).toBe(true);
    document.cookie = "marketing-consent=; Max-Age=0; Path=/";
  });
  it("shares one notification channel and closes it across pagehide (#529)", () => {
    const channels = new Set<object>();
    class Channel extends EventTarget {
      constructor() { super(); channels.add(this); }
      close() { channels.delete(this); }
    }
    vi.stubGlobal("BroadcastChannel", Channel);
    const first = subscribeMarketingConsent(vi.fn());
    const second = subscribeMarketingConsent(vi.fn());
    expect(channels.size).toBe(1);
    window.dispatchEvent(new Event("pagehide"));
    expect(channels.size).toBe(0);
    window.dispatchEvent(new Event("pageshow"));
    expect(channels.size).toBe(1);
    first(); second();
    expect(channels.size).toBe(0);
    vi.unstubAllGlobals();
  });
  it("reloads an already consented tab on a remote denial (#529)", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    writeMarketingConsent("granted");
    render(createElement(MarketingConsentBanner));
    document.cookie = "__Host-cos_consent=denied; Secure; Path=/";
    act(() => { window.dispatchEvent(new Event("storage")); });
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
  it("only accepts granted or denied", () => {
    expect(parseMarketingConsent("__Host-cos_consent=granted")).toBe("granted");
    expect(parseMarketingConsent("__Host-cos_consent=denied")).toBe("denied");
    expect(parseMarketingConsent("__Host-cos_consent=yes")).toBeNull();
    expect(parseMarketingConsent("")).toBeNull();
    expect(parseMarketingConsent(null)).toBeNull();
    expect(MARKETING_CONSENT_KEY).not.toMatch(/ata/i);
    expect(MARKETING_CONSENT_KEY).toBe("__Host-cos_consent");
  });

  it("starts undecided and stores the choice", () => {
    expect(readMarketingConsent()).toBeNull();
    writeMarketingConsent("granted");
    expect(readMarketingConsent()).toBe("granted");
    expect(document.cookie).toContain("__Host-cos_consent_reset=1");
    expect(window.localStorage.getItem(MARKETING_CONSENT_KEY)).toMatch(/^granted:\d+$/);
  });

  it("keeps the choice in the cookie when localStorage throws, and does not grant by default", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readMarketingConsent()).toBeNull();
    writeMarketingConsent("denied");
    expect(readMarketingConsent()).toBe("denied");
    vi.restoreAllMocks();
    writeMarketingConsent("granted");
    window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    expect(readMarketingConsent()).toBeNull();
  });

  it("clears a stored grant when the new value cannot be written", () => {
    writeMarketingConsent("granted");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    writeMarketingConsent("denied");
    vi.restoreAllMocks();
    expect(window.localStorage.getItem(MARKETING_CONSENT_KEY)).toBeNull();
    expect(readMarketingConsent()).toBe("denied");
    writeMarketingConsent("granted");
    window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    expect(readMarketingConsent()).toBeNull();
  });

  it("keeps a readable stored grant when every write throws", () => {
    writeMarketingConsent("granted");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {
      throw new Error("blocked");
    });
    writeMarketingConsent("denied");
    expect(readMarketingConsent()).toBe("granted");
    vi.restoreAllMocks();
    window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    writeMarketingConsent("granted");
    window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    expect(readMarketingConsent()).toBeNull();
  });
});

describe("install gate", () => {
  it("treats a missing vendor list as no vendors, not every vendor", () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: "test" };
    expect([...configuredTrackerVendors(env)].sort()).toEqual([]);
    env.TRACKER_VENDORS = undefined;
    expect([...configuredTrackerVendors(env)].sort()).toEqual([]);
  });

  it("drops event tracker ids until the install enables that vendor", () => {
    const event = {
      gaMeasurementId: "G-EVENT1234",
      metaPixelId: PIXEL,
      linkedinPartnerId: LINKEDIN,
    };
    expect(publicAnalyticsInputForEvent(event).eventGaMeasurementId).toBeNull();
    expect(publicAnalyticsInputForEvent(event).eventMetaPixelId).toBeNull();
    expect(publicAnalyticsInputForEvent(event).eventLinkedinPartnerId).toBeNull();

    stubTrackerEnv({ TRACKER_VENDORS: "ga, linkedin, not-a-vendor" });
    const enabled = publicAnalyticsInputForEvent(event);
    expect(enabled.eventGaMeasurementId).toBe("G-EVENT1234");
    expect(enabled.eventMetaPixelId).toBeNull();
    expect(enabled.eventLinkedinPartnerId).toBe(LINKEDIN);
  });

  it("uses the site LinkedIn id only as the event-page fallback", () => {
    stubTrackerEnv({ SITE_LINKEDIN_PARTNER_ID: LINKEDIN });
    expect(
      publicAnalyticsInputForEvent({ linkedinPartnerId: null }).eventLinkedinPartnerId,
    ).toBe(LINKEDIN);
    expect(
      publicAnalyticsInputForEvent({ linkedinPartnerId: "7654321" }).eventLinkedinPartnerId,
    ).toBe("7654321");
  });

  it("omits advertising pixels when VERCEL_ENV is not production", () => {
    stubTrackerEnv({ VERCEL_ENV: "preview" });
    const plan = buildPublicAnalyticsPlan({
      siteGaMeasurementId: GA,
      siteMetaPixelId: PIXEL,
      eventLinkedinPartnerId: LINKEDIN,
    });
    const all = [...plan.before, ...plan.event, ...plan.after];
    expect(all.some((snippet) => snippet.id.startsWith("ga4"))).toBe(true);
    expect(all.some(isMarketingSnippet)).toBe(false);
    expect(all.some((snippet) => snippet.id.startsWith("meta-pixel"))).toBe(false);
  });
});

describe("which snippets are marketing", () => {
  it("treats Meta and LinkedIn as marketing and Google as analytics", () => {
    const plan = buildPublicAnalyticsPlan({
      siteGaMeasurementId: GA,
      siteMetaPixelId: PIXEL,
      eventLinkedinPartnerId: LINKEDIN,
    });
    const all = [...plan.before, ...plan.event, ...plan.after];
    // LinkedIn is an event-bucket snippet, so it sits before the after-bucket PageView.
    expect(all.filter(isMarketingSnippet).map((snippet) => snippet.id)).toEqual([
      "meta-pixel-loader",
      `meta-pixel-init-${PIXEL}`,
      "linkedin-insight",
      `meta-pixel-pageview-${PIXEL}`,
    ]);
    expect(all.filter((snippet) => !isMarketingSnippet(snippet)).length).toBeGreaterThan(0);
    expect(all.filter((snippet) => snippet.id.startsWith("ga4")).every((snippet) => !isMarketingSnippet(snippet))).toBe(true);
  });

  it("refuses a malformed LinkedIn id", () => {
    expect(buildPublicAnalyticsPlan({ eventLinkedinPartnerId: "<script>" }).event).toEqual([]);
  });
});

describe("custom head tracker scripts", () => {
  it("holds tracker hosts for consent and emits an unclassifiable script in neither bucket", () => {
    const parts = splitCustomHeadByConsent(
      [
        '<script src="https://js.stripe.com/v3" nonce="n"></script>',
        `<script src="https://www.googletagmanager.com/gtag/js?id=${GA}" nonce="n"></script>`,
        "not a script",
        "<script>alert(1)</script>",
      ].join("\n"),
    );
    expect(parts.immediate).toContain("js.stripe.com");
    expect(parts.immediate).not.toContain("googletagmanager");
    expect(parts.immediate).not.toContain("alert");
    expect(parts.gated).toContain("googletagmanager");
    expect(parts.gated).not.toContain("js.stripe.com");
    expect(parts.gated).not.toContain("alert");
    expect(splitCustomHeadByConsent("<div>nope</div>")).toEqual({ immediate: "", gated: "" });
    // A src we cannot parse is not a tracker and not an immediate script.
    expect(splitCustomHeadByConsent('<script src="not a url"></script>')).toEqual({
      immediate: "",
      gated: "",
    });
  });

  it("renders gated markup only after consent, and removes it when consent is withdrawn", () => {
    const html = `<script src="https://www.googletagmanager.com/gtag/js?id=${GA}"></script>`;
    const { container } = render(createElement(ConsentGatedMarkup, { html }));
    expectNoTracker(container);
    act(() => writeMarketingConsent("granted"));
    expect(container.querySelector("script")?.getAttribute("src")).toContain(GA);
    act(() => writeMarketingConsent("denied"));
    expectNoTracker(container);
  });

  it("fetches a consented custom tracker, and does not fetch a tag that was only parsed", async () => {
    const nodeRequire = createRequire(import.meta.url);
    const { JSDOM, requestInterceptor } = nodeRequire("jsdom") as {
      JSDOM: new (
        html: string,
        options?: {
          url?: string;
          runScripts?: "dangerously";
          resources?: { interceptors: unknown[] };
        },
      ) => { window: Window & { close(): void } };
      requestInterceptor: (
        fn: (request: Request) => Promise<Response | undefined>,
      ) => unknown;
    };
    const urls: string[] = [];
    const dom = new JSDOM('<!doctype html><div id="root"></div>', {
      url: "https://example.test/",
      runScripts: "dangerously",
      resources: {
        interceptors: [
          requestInterceptor(async (request) => {
            urls.push(request.url);
            return new Response("/*ok*/", {
              headers: { "content-type": "application/javascript" },
            });
          }),
        ],
      },
    });
    const rootEl = dom.window.document.getElementById("root");
    if (!rootEl) throw new Error("probe root missing");
    const root = createRoot(rootEl);
    const html = [
      `<script src="https://www.googletagmanager.com/gtag/js?id=${GA}" nonce="n"></script>`,
      '<script src="https://js.stripe.com/v3"></script>',
      '<script src="javascript:alert(1)"></script>',
      '<script>alert(1)</script>',
      '<script src="not a url"></script>',
    ].join("");
    try {
      await act(async () => {
        root.render(createElement(MarketingTrackersProvider, null, createElement(ConsentGatedMarkup, { html })));
      });
      expect(urls).toEqual([]);
      await act(async () => {
        writeMarketingConsent("granted");
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(urls.some((url) => url.includes(GA))).toBe(true);
      expect(urls.some((url) => url.includes("js.stripe.com"))).toBe(false);
      expect(urls.some((url) => url.includes("javascript:"))).toBe(false);

      const sink = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(sink);
      sink.innerHTML = `<script src="https://www.googletagmanager.com/gtag/js?id=G-INNERONLY1"></script>`;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(urls.some((url) => url.includes("G-INNERONLY1"))).toBe(false);

      const script = rootEl.querySelector("script");
      expect(script?.getAttribute("src")).toContain(GA);
      expect(script?.nonce).toBe("n");
      await act(async () => {
        writeMarketingConsent("denied");
      });
      expect(rootEl.querySelector("script")).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      dom.window.close();
    }
  });
});

describe("ConsentGatedSnippets", () => {
  const snippets = [
    { id: "ga4-loader", src: `https://www.googletagmanager.com/gtag/js?id=${GA}` },
    { id: "meta-pixel-loader", code: "fbq('init', '1');" },
  ];

  it("injects nothing until the visitor accepts, including after a decline", () => {
    const absent = render(createElement(ConsentGatedSnippets, { snippets }));
    expectNoTracker(absent.container);
    absent.unmount();
    writeMarketingConsent("denied");
    const declined = render(createElement(ConsentGatedSnippets, { snippets }));
    expectNoTracker(declined.container);
  });

  it("emits no tracker tag from the server render, where consent cannot be read", () => {
    const html = renderToString(createElement(ConsentGatedSnippets, { snippets }));
    expect(html).not.toContain("<script");
    expect(html).not.toContain("googletagmanager");
    expect(html).not.toContain("fbq");
    const markup = renderToString(
      createElement(ConsentGatedMarkup, {
        html: `<script src="https://www.googletagmanager.com/gtag/js?id=${GA}"></script>`,
      }),
    );
    expect(markup).not.toContain("<script");
    expect(markup).not.toContain("googletagmanager");
  });

  it("mounts every configured tag once consent is granted, then removes them on withdrawal", () => {
    const { container } = render(createElement(ConsentGatedSnippets, { snippets }));
    expectNoTracker(container);
    act(() => writeMarketingConsent("granted"));
    expect(screen.getByTestId("script-ga4-loader").getAttribute("src")).toContain(GA);
    expect(screen.getByTestId("script-meta-pixel-loader")).toBeTruthy();
    act(() => writeMarketingConsent("denied"));
    expectNoTracker(container);
  });
});

describe("public layout", () => {
  it.each(["checkin", "dashboard", "speaker", "sponsor", "reviewer", "reviewer-invite", "promoter", "reports", "events/demo/reviewer", "events/demo/reviewer-invite"])("omits optional tracking and the banner throughout /%s (#529)", async (family) => {
    stubTrackerEnv({ SITE_GA_MEASUREMENT_ID: GA });
    for (const custom of [false, true]) for (const prefix of ["", "/fr/base"]) for (const suffix of ["", "/", "/demo"]) {
      navigation.route = custom ? mapCustomDomainPath(`/${family}${suffix}`, "demo") : `/${family}${suffix}`;
      navigation.path = `${prefix}/${family}${suffix}`;
      document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
      const view = await renderPublicLayout();
      expect(view.queryByTestId("marketing-consent-banner")).toBeNull();
      expect(view.queryByTestId("cookie-preferences-button")).toBeNull();
      act(() => writeMarketingConsent("granted"));
      expectNoTracker(view.container);
      const markup = render(createElement(ConsentGatedMarkup, { html: '<script src="https://va.vercel-scripts.com/v1/script.js"></script>' }));
      expectNoTracker(markup.container);
      markup.unmount();
      view.unmount();
    }
  });
  it("offers consent for the first-party tracker without vendor configuration", async () => {
    const view = await renderPublicLayout();
    expect(view.getByTestId("marketing-consent-banner")).toBeTruthy();
    expect(view.getByTestId("cookie-preferences-button")).toBeTruthy();
    expectNoTracker(view.container);
    expect(view.getByText("Page body")).toBeTruthy();
  });

  it("renders no tracker tag before consent and the configured tags after it", async () => {
    stubTrackerEnv({
      SITE_GA_MEASUREMENT_ID: GA,
      SITE_META_PIXEL_ID: PIXEL,
      VERCEL_ENV: "",
    });
    const view = await renderPublicLayout();
    expect(view.getByTestId("marketing-consent-banner")).toBeTruthy();
    expect(view.getByTestId("cookie-preferences-button")).toBeTruthy();
    expectNoTracker(view.container);

    act(() => writeMarketingConsent("granted"));
    const html = view.container.innerHTML;
    expect(html).toContain(GA);
    expect(html).toContain(PIXEL);
    expect(html).toContain("googletagmanager.com");
    expect(html).toContain("fbevents.js");
    expect(html).not.toContain("G-OTHER9999");

    act(() => writeMarketingConsent("denied"));
    expectNoTracker(view.container);
  });

  it("changes the rendered id when the install configuration changes", async () => {
    stubTrackerEnv({ SITE_GA_MEASUREMENT_ID: "G-OTHER9999" });
    const view = await renderPublicLayout();
    act(() => writeMarketingConsent("granted"));
    expect(view.container.innerHTML).toContain("G-OTHER9999");
    expect(view.container.innerHTML).not.toContain(GA);
  });
});

describe("cookie preferences", () => {
  it("pins the complete banner text (#529)", () => {
    render(createElement(MarketingConsentBanner));
    expect(screen.getByTestId("marketing-consent-banner").textContent).toBe(
      "Optional analytics and marketing cookies measure how this site is used. They stay off until you accept, and the site works the same either way. See our cookie policy.AcceptDecline",
    );
  });

  it.each([null, "denied"] as const)("keeps the prompt open when Accept cannot replace %s (#529)", (previous) => {
    if (previous) writeMarketingConsent(previous);
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {});
    render(createElement(Fragment, null, createElement(CookiePreferencesButton), createElement(MarketingConsentBanner)));
    fireEvent.click(screen.getByRole("button", { name: "Cookie preferences" }));
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.getByTestId("marketing-consent-banner")).toBeTruthy();
    expect(readMarketingConsent()).toBe(previous);
  });

  it("asks again when a previously accepted consent cookie disappears (#529)", async () => {
    render(createElement(MarketingConsentBanner));
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(screen.queryByTestId("marketing-consent-banner")).toBeNull();
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    await act(async () => { window.dispatchEvent(new Event("storage")); });
    expect(screen.getByTestId("marketing-consent-banner")).toBeTruthy();
  });

  it.each(["ignored", "throws"])("dismisses an undecided banner on Decline when cookie writes are %s (#529)", (mode) => {
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {
      if (mode === "throws") throw new Error("blocked");
    });
    render(createElement(MarketingConsentBanner));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(screen.queryByTestId("marketing-consent-banner")).toBeNull();
    expect(readMarketingConsent()).toBeNull();
    expect(document.cookie).not.toContain("__Host-cos_consent=");
    vi.restoreAllMocks();
  });

  it("renders cookie preferences on public marketing pages (#529)", () => {
    render(createElement(CookiePreferencesButton));
    expect(screen.getByRole("button", { name: "Cookie preferences" })).toBeTruthy();
  });

  it("reopens the prompt after a choice, showing the current choice", () => {
    writeMarketingConsent("denied");
    render(
      createElement(
        Fragment,
        null,
        createElement(CookiePreferencesButton),
        createElement(MarketingConsentBanner),
      ),
    );
    expect(screen.queryByTestId("marketing-consent-banner")).toBeNull();
    fireEvent.click(screen.getByTestId("cookie-preferences-button"));
    expect(screen.getByTestId("marketing-consent-banner")).toBeTruthy();
    expect(screen.getByTestId("marketing-consent-current").textContent).toContain("declined");
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(readMarketingConsent()).toBe("granted");
    expect(screen.queryByTestId("marketing-consent-banner")).toBeNull();
  });

  it("reloads the page when an accepted choice is withdrawn", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    writeMarketingConsent("granted");
    render(
      createElement(
        Fragment,
        null,
        createElement(CookiePreferencesButton),
        createElement(MarketingConsentBanner),
      ),
    );
    fireEvent.click(screen.getByTestId("cookie-preferences-button"));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(readMarketingConsent()).toBe("denied");
    expect(reload).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("does not reload when storage keeps the previous grant", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    writeMarketingConsent("granted");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(
      createElement(
        Fragment,
        null,
        createElement(CookiePreferencesButton),
        createElement(MarketingConsentBanner),
      ),
    );
    fireEvent.click(screen.getByTestId("cookie-preferences-button"));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(readMarketingConsent()).toBe("granted");
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByTestId("marketing-consent-current").textContent).toContain("accepted");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
    writeMarketingConsent("granted");
    window.localStorage.removeItem(MARKETING_CONSENT_KEY);
    document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
  });
});
