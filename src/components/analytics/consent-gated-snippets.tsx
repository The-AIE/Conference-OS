/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import Script from "next/script";
import type { AnalyticsSnippet } from "@/lib/analytics-tags";
import { useMarketingConsent } from "@/lib/hooks/use-marketing-consent";

/**
 * Mounts analytics and marketing scripts only after the visitor accepted.
 * Before that, and after "Decline", nothing is injected, so no third-party
 * request is made and no third-party cookie is set by these snippets.
 */
export function ConsentGatedSnippets({
  snippets,
  nonce,
}: {
  snippets: readonly AnalyticsSnippet[];
  nonce?: string;
}) {
  const consent = useMarketingConsent();
  if (consent !== "granted") return null;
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

/**
 * Organizer custom-head tags whose host is a tracker. Same rule as the
 * snippets: nothing until consent is granted, nothing after it is withdrawn.
 */
export function ConsentGatedMarkup({ html }: { html: string }) {
  const consent = useMarketingConsent();
  if (consent !== "granted" || !html) return null;
  return <div suppressHydrationWarning dangerouslySetInnerHTML={{ __html: html }} />;
}
