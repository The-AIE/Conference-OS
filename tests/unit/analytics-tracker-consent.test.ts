/**
 * @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import {
  MARKETING_CONSENT_KEY,
  writeMarketingConsent,
} from "@/lib/marketing-consent";
const navigation = vi.hoisted(() => ({ path: "/events/demo" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.path,
  useParams: () => ({ eventSlug: "demo" }),
}));
const fetchMock = vi
  .fn()
  .mockResolvedValue(new Response(null, { status: 204 }));
beforeEach(() => {
  window.localStorage.clear();
  writeMarketingConsent("denied");
  window.localStorage.removeItem(MARKETING_CONSENT_KEY);
  document.cookie = "__Host-cos_consent=; Max-Age=0; Secure; Path=/";
  navigation.path = "/events/demo";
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

it.each(["checkin", "dashboard", "speaker", "sponsor", "reviewer", "promoter", "reports", "events/demo/reviewer", "events/demo/reviewer-invite"])("never posts tracking from /%s (#529)", (family) => {
  writeMarketingConsent("granted");
  for (const suffix of ["", "/demo"]) {
    navigation.path = `/${family}${suffix}`;
    const view = render(createElement(AnalyticsTracker));
    expect(fetchMock).not.toHaveBeenCalled();
    view.unmount();
  }
});

it.each(["/events/demo", "/events/demo/reviewer-guide", "/events/reviewer", "/reviewers"])("still tracks public /reviewer lookalike %s (#529)", (path) => {
  writeMarketingConsent("granted");
  navigation.path = path;
  render(createElement(AnalyticsTracker));
  expect(JSON.parse(fetchMock.mock.calls[0][1].body).path).toBe(path);
});
