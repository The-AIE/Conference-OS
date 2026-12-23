/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPublicAnalyticsPlan,
  type PublicAnalyticsPlan,
} from "@/lib/analytics-tags";

const SITE_GA = "G-95DMNF2NM4";
const SITE_PIXEL = "1319498829554728";
const EVENT_GA = "G-EVENT12345";
const EVENT_PIXEL = "222222222222";

function body(plan: PublicAnalyticsPlan): string {
  return [...plan.before, ...plan.event, ...plan.after]
    .map((snippet) => snippet.src ?? snippet.code ?? "")
    .join("\n");
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function ids(snippets: PublicAnalyticsPlan["before"]): string[] {
  return snippets.map((snippet) => snippet.id);
}

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "");
});

describe("buildPublicAnalyticsPlan", () => {
  it("configures a shared site and event id once, with one loader and one PageView", () => {
    const shared = buildPublicAnalyticsPlan({
      siteGaMeasurementId: ` ${SITE_GA} `,
      siteMetaPixelId: SITE_PIXEL,
      eventGaMeasurementId: SITE_GA.toLowerCase(),
      eventMetaPixelId: SITE_PIXEL,
    });
    const text = body(shared);
    expect(shared.event).toEqual([]);
    expect(text).not.toContain(SITE_GA.toLowerCase());
    expect(ids(shared.before)).toEqual([
      "ga4-loader",
      `ga4-config-${SITE_GA}`,
      "meta-pixel-loader",
      `meta-pixel-init-${SITE_PIXEL}`,
    ]);
    expect(ids(shared.after)).toEqual([`meta-pixel-pageview-${SITE_PIXEL}`]);
    expect(count(text, "googletagmanager.com/gtag/js")).toBe(1);
    expect(count(text, "gtag('config'")).toBe(1);
    expect(count(text, "fbevents.js")).toBe(1);
    expect(count(text, "fbq('init'")).toBe(1);
    expect(count(text, "fbq('trackSingle'")).toBe(1);
    expect(text).not.toContain("fbq('track',");
    expect(shared.before.map((snippet) => snippet.code ?? "").join("")).not.toContain(
      "PageView",
    );
  });

  it("configures distinct site and event ids once each, one PageView per pixel", () => {
    const both = buildPublicAnalyticsPlan({
      siteGaMeasurementId: SITE_GA,
      siteMetaPixelId: SITE_PIXEL,
      eventGaMeasurementId: EVENT_GA,
      eventMetaPixelId: EVENT_PIXEL,
    });
    const text = body(both);
    expect(ids(both.event)).toEqual([
      `ga4-config-${EVENT_GA}`,
      `meta-pixel-init-${EVENT_PIXEL}`,
    ]);
    expect(count(text, "googletagmanager.com/gtag/js")).toBe(1);
    expect(count(text, "gtag('config'")).toBe(2);
    expect(count(text, "fbevents.js")).toBe(1);
    expect(count(text, "fbq('init'")).toBe(2);
    expect(count(text, "fbq('trackSingle'")).toBe(2);
    expect(text).not.toContain("fbq('track',");
    expect(text).toContain(`window.gtag('config', '${EVENT_GA}')`);
    expect(text).toContain(`fbq('trackSingle', '${EVENT_PIXEL}', 'PageView')`);
  });

  it("omits a missing or malformed id and never interpolates it", () => {
    const absent = buildPublicAnalyticsPlan({
      eventGaMeasurementId: EVENT_GA,
      eventMetaPixelId: EVENT_PIXEL,
    });
    const absentText = body(absent);
    expect(absent.before).toEqual([]);
    expect(absent.after).toEqual([]);
    expect(ids(absent.event)).toEqual([
      "ga4-loader",
      `ga4-config-${EVENT_GA}`,
      "meta-pixel-loader",
      `meta-pixel-init-${EVENT_PIXEL}`,
    ]);
    expect(count(absentText, "fbq('trackSingle'")).toBe(1);
    expect(absentText).not.toContain("fbq('track',");

    const malformed = body(
      buildPublicAnalyticsPlan({
        siteGaMeasurementId: "G-95DMNF2NM4');alert(1)//",
        siteMetaPixelId: "1319498829554728</script>",
        eventGaMeasurementId: EVENT_GA,
        eventMetaPixelId: "123456\\",
      }),
    );
    expect(malformed).not.toContain("alert");
    expect(malformed).not.toContain("</script>");
    expect(malformed).not.toContain("fbq(");
    expect(malformed).toContain(EVENT_GA);
    expect(buildPublicAnalyticsPlan()).toEqual({ before: [], event: [], after: [] });
    expect(
      buildPublicAnalyticsPlan({ siteGaMeasurementId: "UA-123", siteMetaPixelId: "pixel" })
        .before,
    ).toEqual([]);
  });

  it("dedupes a lowercase event GA id against the site id", () => {
    const plan = buildPublicAnalyticsPlan({
      siteGaMeasurementId: "G-EVENTAAAA",
      eventGaMeasurementId: "g-eventaaaa",
    });
    const text = body(plan);
    expect(plan.event).toEqual([]);
    expect(count(text, "gtag('config', 'G-EVENTAAAA')")).toBe(1);
    expect(text).not.toContain("g-eventaaaa");
    expect(ids(plan.before)).toContain("ga4-config-G-EVENTAAAA");
  });
});

describe("analytics tag wiring", () => {
  function source(rel: string): string {
    return readFileSync(path.join(process.cwd(), rel), "utf8");
  }

  it("mounts site tags only from the public route group", () => {
    const pub = source("src/app/(public)/layout.tsx");
    expect(pub).toContain('<SiteAnalytics position="before" />');
    expect(pub).toContain('<SiteAnalytics position="after" />');
    expect(pub).not.toContain("ga-disable");
    for (const rel of [
      "src/app/layout.tsx",
      "src/app/(public)/layout.tsx",
      "src/app/(admin)/layout.tsx",
      "src/app/(embed)/layout.tsx",
      "src/app/(public)/events/[eventSlug]/layout.tsx",
    ]) {
      expect(source(rel)).not.toContain("PublicTrackingScope");
    }
    for (const rel of [
      "src/app/layout.tsx",
      "src/app/(admin)/layout.tsx",
      "src/app/(embed)/layout.tsx",
    ]) {
      expect(source(rel)).not.toContain("SiteAnalytics");
    }
  });

  it("event layout uses the shared plan and does not inline a tracker", () => {
    const layout = source("src/app/(public)/events/[eventSlug]/layout.tsx");
    const analytics = source("src/components/analytics/site-analytics.tsx");
    expect(analytics).toContain("event.gaMeasurementId");
    expect(analytics).toContain("event.metaPixelId");
    expect(analytics).toContain("event.linkedinPartnerId");
    expect(layout).toContain("publicAnalyticsInputForEvent(event)");
    expect(layout).not.toContain("ga-disable");
    expect(layout).not.toContain("fbevents.js");
    expect(layout).not.toContain("googletagmanager.com/gtag/js");
    expect(layout).not.toContain("snap.licdn.com");
    expect(source("src/lib/analytics-tags.ts")).toContain(
      "snap.licdn.com/li.lms-analytics/insight.min.js",
    );
  });
});
