/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { useEffect, useRef } from "react";
import Script from "next/script";
import { useMarketingTrackersPresent } from "./marketing-trackers-context";
import type { AnalyticsSnippet } from "@/lib/analytics-tags";
import { useMarketingConsent } from "@/lib/hooks/use-marketing-consent";
import { mountTrackerScripts } from "@/lib/mount-tracker-scripts";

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
  const trackingAllowed = useMarketingTrackersPresent();
  if (!trackingAllowed || consent !== "granted") return null;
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
 *
 * The nodes are created and appended. innerHTML would put the tags in the
 * document and the browser would not run them.
 */
export function ConsentGatedMarkup({ html }: { html: string }) {
  const consent = useMarketingConsent();
  const trackingAllowed = useMarketingTrackersPresent();
  const hostRef = useRef<HTMLDivElement>(null);
  const granted = trackingAllowed && consent === "granted" && html.trim().length > 0;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !granted) return;
    return mountTrackerScripts(host, html);
  }, [granted, html]);

  if (!granted) return null;
  return <div ref={hostRef} suppressHydrationWarning />;
}
