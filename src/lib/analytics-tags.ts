/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { safeGaMeasurementId, safeMetaPixelId } from "@/lib/analytics-ids";

/**
 * Shared plan for the (public) layout (`before` / `after`) and the event
 * layout (`event` only). One loader per vendor. `gtag('config')` and
 * `fbq('init')` once per distinct id; the script id includes that id, so
 * next/script still runs event B and does not re-fire a return to A.
 * Page views are `fbq('trackSingle', id, 'PageView')` and `gtag('config')`
 * (`send_page_view` defaults to true). No broadcast `fbq('track')` — it
 * would hit every pixel already inited. GA ids arrive uppercased from
 * `safeGaMeasurementId`, so site/event equality is exact.
 *
 * Known limit (Mark, 2026-09-25): tags are only rendered under (public).
 * Once loaded they persist for the document, so a client-side navigation
 * into a non-public route can send that route's URL as a page view.
 * These snippets do not explicitly send form-field values; automatic
 * vendor collection (e.g. GA enhanced measurement) depends on vendor
 * settings.
 */

export type AnalyticsSnippet = { id: string; src?: string; code?: string };

export type PublicAnalyticsPlan = {
  before: AnalyticsSnippet[];
  event: AnalyticsSnippet[];
  after: AnalyticsSnippet[];
};

export type PublicAnalyticsInput = {
  siteGaMeasurementId?: string | null;
  siteMetaPixelId?: string | null;
  eventGaMeasurementId?: string | null;
  eventMetaPixelId?: string | null;
};

/** Stock loader only. Init stays outside so a second id is not skipped by `if (f.fbq) return`. */
const META_LOADER = `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
document,'script','https://connect.facebook.net/en_US/fbevents.js');`;

const META_LOADER_SNIPPET: AnalyticsSnippet = {
  id: "meta-pixel-loader",
  code: META_LOADER,
};

function gaConfigId(id: string): string {
  return `ga4-config-${id}`;
}

function gaLoader(id: string): AnalyticsSnippet {
  return {
    id: "ga4-loader",
    src: `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`,
  };
}

function gaBoot(id: string): AnalyticsSnippet {
  return {
    id: gaConfigId(id),
    code: `window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', '${id}');`,
  };
}

function gaExtra(id: string): AnalyticsSnippet {
  return {
    id: gaConfigId(id),
    code: `window.dataLayer = window.dataLayer || [];
window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
window.gtag('config', '${id}');`,
  };
}

function metaInit(id: string, pageView: boolean): AnalyticsSnippet {
  const track = pageView
    ? `\nfbq('trackSingle', '${id}', 'PageView');`
    : "";
  return {
    id: `meta-pixel-init-${id}`,
    code: `fbq('init', '${id}');${track}`,
  };
}

function metaPageView(id: string): AnalyticsSnippet {
  return {
    id: `meta-pixel-pageview-${id}`,
    code: `fbq('trackSingle', '${id}', 'PageView');`,
  };
}

export function buildPublicAnalyticsPlan(
  input: PublicAnalyticsInput = {},
): PublicAnalyticsPlan {
  const siteGa = safeGaMeasurementId(input.siteGaMeasurementId);
  const eventGaRaw = safeGaMeasurementId(input.eventGaMeasurementId);
  const eventGa = eventGaRaw && siteGa && eventGaRaw === siteGa ? null : eventGaRaw;

  const sitePixel = safeMetaPixelId(input.siteMetaPixelId);
  const eventPixelRaw = safeMetaPixelId(input.eventMetaPixelId);
  const eventPixel =
    eventPixelRaw && sitePixel && eventPixelRaw === sitePixel
      ? null
      : eventPixelRaw;

  const before: AnalyticsSnippet[] = [];
  const event: AnalyticsSnippet[] = [];
  const after: AnalyticsSnippet[] = [];

  if (siteGa) before.push(gaLoader(siteGa), gaBoot(siteGa));
  if (eventGa && siteGa) event.push(gaExtra(eventGa));
  else if (eventGa) event.push(gaLoader(eventGa), gaBoot(eventGa));

  if (sitePixel) {
    before.push(META_LOADER_SNIPPET, metaInit(sitePixel, false));
    after.push(metaPageView(sitePixel));
  }
  if (eventPixel && sitePixel) {
    event.push(metaInit(eventPixel, true));
  } else if (eventPixel) {
    event.push(META_LOADER_SNIPPET, metaInit(eventPixel, true));
  }

  return { before, event, after };
}
