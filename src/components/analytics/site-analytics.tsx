/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Script from "next/script";
import { headers } from "next/headers";
import { CSP_NONCE_HEADER } from "@/lib/security-headers";
import {
  buildPublicAnalyticsPlan,
  type AnalyticsSnippet,
  type PublicAnalyticsInput,
} from "@/lib/analytics-tags";

/** Server-only. Read per request; not inlined at build. */
export function siteAnalyticsEnv(): Pick<
  PublicAnalyticsInput,
  "siteGaMeasurementId" | "siteMetaPixelId"
> {
  const env = process.env;
  return {
    siteGaMeasurementId: env.SITE_GA_MEASUREMENT_ID,
    siteMetaPixelId: env.SITE_META_PIXEL_ID,
  };
}

export function AnalyticsSnippets({
  snippets,
  nonce,
}: {
  snippets: readonly AnalyticsSnippet[];
  nonce?: string;
}) {
  if (snippets.length === 0) return null;
  return snippets.map((snippet) => (
    <Script
      key={snippet.id}
      id={snippet.id}
      src={snippet.src}
      strategy="afterInteractive"
      nonce={nonce}
    >
      {snippet.src ? undefined : snippet.code}
    </Script>
  ));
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
