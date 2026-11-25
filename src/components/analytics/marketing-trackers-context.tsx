/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
"use client";

import { createContext, useContext, type ReactNode } from "react";

const MarketingTrackersContext = createContext(false);

/**
 * Marks that this page can load consent-gated trackers, so the footer can
 * offer a way to change the choice. Nested providers combine: any one is enough.
 */
export function MarketingTrackersProvider({
  present,
  children,
}: {
  present: boolean;
  children?: ReactNode;
}) {
  const inherited = useContext(MarketingTrackersContext);
  return (
    <MarketingTrackersContext.Provider value={inherited || present}>
      {children}
    </MarketingTrackersContext.Provider>
  );
}

export function useMarketingTrackersPresent(): boolean {
  return useContext(MarketingTrackersContext);
}
