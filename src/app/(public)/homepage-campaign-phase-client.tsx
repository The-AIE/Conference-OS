'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  createContext,
  useContext,
  useLayoutEffect,
  type ReactNode,
} from 'react';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';

type SetHomepageCampaignPhase = (
  phase: ResolvedCampaignPhase | null,
) => void;

const HomepageCampaignPhaseContext =
  createContext<SetHomepageCampaignPhase | null>(null);

export function HomepageCampaignPhaseProvider({
  children,
  setPhase,
}: {
  children?: ReactNode;
  setPhase: SetHomepageCampaignPhase;
}) {
  return (
    <HomepageCampaignPhaseContext.Provider value={setPhase}>
      {children}
    </HomepageCampaignPhaseContext.Provider>
  );
}

/**
 * Refresh the persistent public layout when App Router soft-navigation mounts
 * or unmounts the homepage. The direct/no-JS response still comes from the
 * server layout's request-cached phase; this bridge keeps later navigations on
 * the same phase object as the newly rendered hero before the browser paints.
 */
export function HomepageCampaignPhaseBridge({
  phase,
}: {
  phase: ResolvedCampaignPhase | null;
}) {
  const setPhase = useContext(HomepageCampaignPhaseContext);

  useLayoutEffect(() => {
    if (!setPhase) return;
    setPhase(phase);
    return () => setPhase(null);
  }, [phase, setPhase]);

  return null;
}
