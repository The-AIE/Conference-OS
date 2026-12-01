/**
 * @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { act, cleanup, render as renderComponent } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { FlightRouterState } from "next/dist/shared/lib/app-router-types";
import type * as NextNavigation from "next/navigation";
import { MarketingTrackersProvider } from "@/components/analytics/marketing-trackers-context";
import { CookiePreferencesButton } from "@/components/analytics/cookie-preferences-button";
import { mapCustomDomainPath } from "@/lib/custom-domain-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import {
  MARKETING_CONSENT_KEY,
  writeMarketingConsent,
} from "@/lib/marketing-consent";
const navigation = vi.hoisted(() => ({ path: "/events/demo", route: "/events/demo" }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof NextNavigation>(),
  usePathname: () => navigation.path,
  useParams: () => ({ eventSlug: "demo" }),
}));
function Route({ children }: { children?: ReactNode }) {
  const parentTree = ["(public)", { children: ["(pages)", ...navigation.route.split("/").filter(Boolean)].reduceRight<FlightRouterState>((tree, segment) => [segment, { children: tree }], ["__PAGE__", {}]) }] as FlightRouterState;
  const value = { parentTree } as NonNullable<React.ContextType<typeof LayoutRouterContext>>;
  return createElement(LayoutRouterContext.Provider, { value }, createElement(MarketingTrackersProvider, null, children));
}
const render = (ui: ReactNode) => renderComponent(ui, { wrapper: Route });
const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
beforeEach(() => {
  window.localStorage.clear();
  writeMarketingConsent("denied");
  window.localStorage.removeItem(MARKETING_CONSENT_KEY);
  document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
  navigation.path = "/events/demo";
  navigation.route = "/events/demo";
  window.history.replaceState(
    {},
    "",
    "/events/demo?gclid=click-test&utm_source=search",
  );
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe("browser tracking consent (#529)", () => {
  it("fails closed without the public layout (#529)", () => {
    writeMarketingConsent("granted");
    renderComponent(createElement(AnalyticsTracker));
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("sends nothing while undecided or declined, starts on acceptance, and stops on withdrawal", () => {
    const view = render(createElement(AnalyticsTracker));
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => writeMarketingConsent("denied"));
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => writeMarketingConsent("granted"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      path: "/events/demo",
      clickIds: { gclid: "click-test" },
      utm: { source: "search" },
    });
    view.rerender(createElement(AnalyticsTracker));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => writeMarketingConsent("denied"));
    navigation.path = "/events/demo/register";
    view.rerender(createElement(AnalyticsTracker));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    act(() => writeMarketingConsent("granted"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    navigation.route = "/events/demo/reviewer";
    view.rerender(createElement(AnalyticsTracker));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    navigation.route = "/events/demo/register";
    view.rerender(createElement(AnalyticsTracker));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it("ignores legacy grants and fails closed when cookies are blocked or another tab withdraws", () => {
    window.localStorage.setItem(MARKETING_CONSENT_KEY, "granted");
    const view = render(createElement(AnalyticsTracker));
    expect(fetchMock).not.toHaveBeenCalled();
    const blocked = vi.spyOn(document, "cookie", "set").mockImplementation(() => {});
    act(() => writeMarketingConsent("granted"));
    expect(fetchMock).not.toHaveBeenCalled();
    blocked.mockRestore();
    act(() => writeMarketingConsent("granted"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Another tab withdraws without delivering a storage event to this tab.
    document.cookie = "__Host-cos_consent=denied; Secure; Path=/";
    navigation.path = "/events/demo/schedule";
    view.rerender(createElement(AnalyticsTracker));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("publishes consent synchronously to the next HTTP request", () => {
    writeMarketingConsent("granted");
    expect(document.cookie).toContain("__Host-cos_consent=granted");
    writeMarketingConsent("denied");
    expect(document.cookie).toContain("__Host-cos_consent=denied");
    expect(document.cookie).not.toContain("__Host-cos_consent=granted");
  });
});

it.each(["checkin", "dashboard", "speaker", "sponsor", "reviewer", "reviewer-invite", "promoter", "reports", "events/demo/reviewer", "events/demo/reviewer-invite"])("never posts tracking from /%s (#529)", (family) => {
  writeMarketingConsent("granted");
  for (const custom of [false, true]) for (const prefix of ["", "/fr/base"]) for (const suffix of ["", "/", "/demo"]) {
    navigation.route = custom ? mapCustomDomainPath(`/${family}${suffix}`, "demo") : `/${family}${suffix}`;
    navigation.path = `${prefix}/${family}${suffix}`;
    expect(renderToString(createElement(Route, null, createElement(CookiePreferencesButton)))).toBe("");
    const view = render(createElement(AnalyticsTracker));
    expect(fetchMock).not.toHaveBeenCalled();
    view.unmount();
  }
});

it.each(["/events/demo", "/events/demo/reviewer-guide", "/events/reviewer", "/reviewers"])("still tracks public /reviewer lookalike %s (#529)", (path) => {
  writeMarketingConsent("granted");
  navigation.path = path;
  navigation.route = path;
  expect(renderToString(createElement(Route, null, createElement(CookiePreferencesButton)))).toContain("Cookie preferences");
  render(createElement(AnalyticsTracker));
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).path).toBe(path);
});
