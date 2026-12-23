/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useSelectedLayoutSegments } from "next/navigation";

const MarketingTrackersContext = createContext(false);

/** Public-layout boundary: matched routes on SSR and navigation, never the browser URL. */
export function MarketingTrackersProvider({ children }: { children?: ReactNode }) {
  const segments = useSelectedLayoutSegments()?.filter((segment) => !segment.startsWith("("));
  const section = segments?.[0] === "events" ? segments[2] : segments?.[0];
  const present = !!segments && !["checkin", "dashboard", "speaker", "sponsor", "reviewer", "reviewer-invite", "promoter", "reports"].includes(section ?? "");
  return <MarketingTrackersContext.Provider value={present}>{children}</MarketingTrackersContext.Provider>;
}

export function useMarketingTrackersPresent(): boolean {
  return useContext(MarketingTrackersContext);
}
