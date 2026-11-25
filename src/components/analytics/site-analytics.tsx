/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { headers } from "next/headers";
import { CSP_NONCE_HEADER } from "@/lib/security-headers";
import {
  buildPublicAnalyticsPlan,
  type AnalyticsSnippet,
  type PublicAnalyticsInput,
  type PublicAnalyticsPlan,
} from "@/lib/analytics-tags";
import { ConsentGatedSnippets } from "@/components/analytics/consent-gated-snippets";
import { MarketingConsentBanner } from "@/components/analytics/marketing-consent-banner";
import { configuredTrackerVendors } from "@/lib/tracker-hosts";

/** Server-only. Read per request; not inlined at build. */
export function siteAnalyticsEnv(
  env: NodeJS.ProcessEnv = process.env,
): Pick<PublicAnalyticsInput, "siteGaMeasurementId" | "siteMetaPixelId"> {
  return {
    siteGaMeasurementId: env.SITE_GA_MEASUREMENT_ID,
    siteMetaPixelId: env.SITE_META_PIXEL_ID,
  };
}

/**
 * Event ids are included only for vendors the install enabled. A site
 * LinkedIn partner id is the fallback when the event row has none.
 */
export function publicAnalyticsInputForEvent(
  event: {
    gaMeasurementId?: string | null;
    metaPixelId?: string | null;
    linkedinPartnerId?: string | null;
  },
  env: NodeJS.ProcessEnv = process.env,
): PublicAnalyticsInput {
  const vendors = configuredTrackerVendors(env);
  const eventLinkedin = event.linkedinPartnerId?.trim()
    ? event.linkedinPartnerId
    : env.SITE_LINKEDIN_PARTNER_ID;
  return {
    ...siteAnalyticsEnv(env),
    eventGaMeasurementId: vendors.has("ga") ? event.gaMeasurementId ?? null : null,
    eventMetaPixelId: vendors.has("meta") ? event.metaPixelId ?? null : null,
    eventLinkedinPartnerId: vendors.has("linkedin") ? eventLinkedin ?? null : null,
  };
}

export function planHasSnippets(plan: PublicAnalyticsPlan): boolean {
  return plan.before.length + plan.event.length + plan.after.length > 0;
}

/** Site-level tags are the before/after buckets. LinkedIn stays on the event bucket. */
export function siteHasTrackers(env: NodeJS.ProcessEnv = process.env): boolean {
  const plan = buildPublicAnalyticsPlan(siteAnalyticsEnv(env));
  return plan.before.length + plan.after.length > 0;
}

export function AnalyticsSnippets({
  snippets,
  nonce,
}: {
  snippets: readonly AnalyticsSnippet[];
  nonce?: string;
}) {
  if (snippets.length === 0) return null;
  return <ConsentGatedSnippets snippets={snippets} nonce={nonce} />;
}

/** The consent prompt, only when the site-level plan includes a tracker. */
export function SiteConsentBanner() {
  return siteHasTrackers() ? <MarketingConsentBanner /> : null;
}

export async function SiteAnalytics({
  position,
}: {
  position: "before" | "after";
}) {
  const plan = buildPublicAnalyticsPlan(siteAnalyticsEnv());
  const snippets = position === "before" ? plan.before : plan.after;
  if (snippets.length === 0) return null;
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;
  return <AnalyticsSnippets snippets={snippets} nonce={nonce} />;
}
