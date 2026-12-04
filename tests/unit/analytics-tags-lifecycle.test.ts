/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** @vitest-environment jsdom */

/** Real next/script: an id runs once per document, which snippet text cannot show. */

import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsSnippets } from "@/components/analytics/site-analytics";
import { MarketingTrackersProvider } from "@/components/analytics/marketing-trackers-context";
import { writeMarketingConsent } from "@/lib/marketing-consent";
import {
  buildPublicAnalyticsPlan,
  type PublicAnalyticsInput,
} from "@/lib/analytics-tags";

vi.mock("next/navigation", () => ({ useSelectedLayoutSegments: () => ["events", "demo"] }));

const SITE = {
  siteGaMeasurementId: "G-SITE1111",
  siteMetaPixelId: "111111111111",
};
const EVENT_A = {
  eventGaMeasurementId: "G-AAAA9999",
  eventMetaPixelId: "222222222222",
};
const EVENT_B = {
  eventGaMeasurementId: "G-EVENTBBBB",
  eventMetaPixelId: "333333333333",
};

type FbqCall = unknown[];
const fbqCalls: FbqCall[] = [];

/** next/script runs inline code on the JSDOM window, not the Vitest global. */
function scriptWindow(): Window {
  const jsdom = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom;
  return jsdom?.window ?? window;
}

function installFbq(): void {
  fbqCalls.length = 0;
  const record = (...args: unknown[]) => {
    fbqCalls.push(args);
  };
  for (const host of new Set([scriptWindow(), window])) {
    const bag = host as unknown as {
      fbq: typeof record;
      dataLayer?: unknown;
      gtag?: unknown;
    };
    bag.fbq = record;
    bag.dataLayer = undefined;
    try {
      delete bag.gtag;
    } catch {
      bag.gtag = undefined;
    }
  }
}

function fbqInits(): string[] {
  return fbqCalls
    .filter((call) => call[0] === "init")
    .map((call) => String(call[1]));
}

function pageViews(pixel: string): number {
  return fbqCalls.filter(
    (call) =>
      call[0] === "trackSingle" && call[1] === pixel && call[2] === "PageView",
  ).length;
}

function gaConfigs(): string[] {
  const layer =
    (scriptWindow() as unknown as { dataLayer?: ArrayLike<unknown>[] }).dataLayer ??
    [];
  const ids: string[] = [];
  for (const item of layer) {
    const entry = Array.from(item);
    if (entry[0] === "config" && typeof entry[1] === "string") ids.push(entry[1]);
  }
  return ids;
}

function Tree(input: PublicAnalyticsInput) {
  const plan = buildPublicAnalyticsPlan(input);
  const eventKey = plan.event.map((snippet) => snippet.id).join("|") || "none";
  return createElement(
    Fragment,
    null,
    createElement(AnalyticsSnippets, { snippets: plan.before, nonce: "n" }),
    createElement(
      "div",
      { key: eventKey },
      createElement(AnalyticsSnippets, { snippets: plan.event, nonce: "n" }),
    ),
    createElement(AnalyticsSnippets, { snippets: plan.after, nonce: "n" }),
  );
}

describe("public analytics lifecycle", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubEnv("VERCEL_ENV", "");
    window.localStorage.clear();
    writeMarketingConsent("granted");
    installFbq();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.localStorage.clear();
    vi.unstubAllEnvs();
  });

  async function render(input: PublicAnalyticsInput) {
    await act(async () => {
      root.render(createElement(MarketingTrackersProvider, null, Tree(input)));
    });
  }

  it("fires one PageView per pixel and does not re-init a seen script id", async () => {
    await render({
      ...SITE,
      eventGaMeasurementId: SITE.siteGaMeasurementId,
      eventMetaPixelId: SITE.siteMetaPixelId,
    });
    expect(fbqInits()).toEqual([SITE.siteMetaPixelId]);
    expect(pageViews(SITE.siteMetaPixelId)).toBe(1);
    expect(fbqCalls.some((call) => call[0] === "track")).toBe(false);
    expect(gaConfigs()).toEqual([SITE.siteGaMeasurementId]);

    await render({ ...SITE, ...EVENT_A });
    expect(fbqInits()).toEqual([SITE.siteMetaPixelId, EVENT_A.eventMetaPixelId]);
    expect(pageViews(EVENT_A.eventMetaPixelId)).toBe(1);
    expect(pageViews(SITE.siteMetaPixelId)).toBe(1);
    expect(fbqCalls.some((call) => call[0] === "track")).toBe(false);
    expect(gaConfigs()).toEqual([
      SITE.siteGaMeasurementId,
      EVENT_A.eventGaMeasurementId,
    ]);

    await render({ ...SITE, ...EVENT_B });
    expect(fbqInits()).toEqual([
      SITE.siteMetaPixelId,
      EVENT_A.eventMetaPixelId,
      EVENT_B.eventMetaPixelId,
    ]);
    expect(pageViews(EVENT_B.eventMetaPixelId)).toBe(1);
    expect(pageViews(EVENT_A.eventMetaPixelId)).toBe(1);
    expect(gaConfigs()).toEqual([
      SITE.siteGaMeasurementId,
      EVENT_A.eventGaMeasurementId,
      EVENT_B.eventGaMeasurementId,
    ]);

    await render({ ...SITE, ...EVENT_A });
    expect(pageViews(EVENT_A.eventMetaPixelId)).toBe(1);
    expect(
      fbqInits().filter((id) => id === EVENT_A.eventMetaPixelId),
    ).toHaveLength(1);
    expect(
      gaConfigs().filter((id) => id === EVENT_A.eventGaMeasurementId),
    ).toEqual([EVENT_A.eventGaMeasurementId]);
  });

  it("configs G-EVENTAAAA once when the next event id differs only by case", async () => {
    await render({ eventGaMeasurementId: "G-EVENTAAAA" });
    await render({ eventGaMeasurementId: "g-eventaaaa" });
    expect(gaConfigs()).toEqual(["G-EVENTAAAA"]);
  });
});
