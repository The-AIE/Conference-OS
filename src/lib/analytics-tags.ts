/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { safeGaMeasurementId, safeLinkedinPartnerId, safeMetaPixelId } from "@/lib/analytics-ids";
import { marketingTrackersLive } from "@/lib/tracker-hosts";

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
 *
 * The plan builds tags. AnalyticsSnippets does not emit any of them until
 * the visitor's consent is "granted". Meta and LinkedIn are also omitted
 * from the plan unless marketingTrackersLive() is true.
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
  eventLinkedinPartnerId?: string | null;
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

const LINKEDIN_SNIPPET_ID = "linkedin-insight";

/** LinkedIn Insight Tag for one partner id (already validated by the caller). */
function linkedinInsight(id: string): AnalyticsSnippet {
  return {
    id: LINKEDIN_SNIPPET_ID,
    code: `_linkedin_partner_id = '${id}';
window._linkedin_data_partner_ids = window._linkedin_data_partner_ids || [];
window._linkedin_data_partner_ids.push(_linkedin_partner_id);
(function(l){if(!l){window.lintrk=function(a,b){window.lintrk.q.push([a,b])};
window.lintrk.q=[]}var s=document.getElementsByTagName('script')[0];
var b=document.createElement('script');b.type='text/javascript';b.async=true;
b.src='https://snap.licdn.com/li.lms-analytics/insight.min.js';
s.parentNode.insertBefore(b,s)})(window.lintrk);`,
  };
}

/** Snippets that set third-party marketing cookies. GA is analytics, not this. */
export function isMarketingSnippet(snippet: AnalyticsSnippet): boolean {
  return (
    snippet.id.startsWith("meta-pixel") || snippet.id === LINKEDIN_SNIPPET_ID
  );
}

export function buildPublicAnalyticsPlan(
  input: PublicAnalyticsInput = {},
): PublicAnalyticsPlan {
  const siteGa = safeGaMeasurementId(input.siteGaMeasurementId);
  const eventGaRaw = safeGaMeasurementId(input.eventGaMeasurementId);
  const eventGa = eventGaRaw && siteGa && eventGaRaw === siteGa ? null : eventGaRaw;

  // Advertising pixels stay off preview and any other non-production
  // VERCEL_ENV. Unset means local, tests, or a self-hosted install.
  const adsLive = marketingTrackersLive();
  const sitePixel = adsLive ? safeMetaPixelId(input.siteMetaPixelId) : null;
  const eventPixelRaw = adsLive ? safeMetaPixelId(input.eventMetaPixelId) : null;
  const eventPixel =
    eventPixelRaw && sitePixel && eventPixelRaw === sitePixel
      ? null
      : eventPixelRaw;
  const linkedinId = adsLive
    ? safeLinkedinPartnerId(input.eventLinkedinPartnerId)
    : null;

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

  if (linkedinId) event.push(linkedinInsight(linkedinId));

  return { before, event, after };
}
