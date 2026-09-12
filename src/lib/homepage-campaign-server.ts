/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { cache } from 'react';
import type { ResolvedCampaignPhase } from '@/lib/campaign-phase';
import { loadCampaignPhase } from '@/lib/campaign-phase-server';
import {
  planHomepage,
  RENDERABLE_SECTION_TYPES,
} from '@/lib/homepage-compose';
import {
  applyHomepageSectionVisibility,
  loadHomepageSectionSnapshot,
  type HomepageSectionSnapshot,
  type HomepageSectionVisibilityOverlay,
  type ResolvedSection,
} from '@/lib/homepage-sections';
import { splitHomepagePlanBySurface } from '@/lib/homepage-surfaces';
import { prisma } from '@/lib/db';
import { createLogger } from '@/lib/logger';

const log = createLogger('lib-homepage-campaign');
const RENDERABLE = new Set(RENDERABLE_SECTION_TYPES);

/**
 * Homepage fragments with a stable server-rendered owner. Unknown fragments
 * fail closed until their renderer publishes an equally stable target.
 */
const HOMEPAGE_ANCHOR_TYPES = Object.freeze({
  events: 'EVENTS_DIRECTORY',
  subscribe: 'NEWSLETTER',
} as const);

export interface ResolvedCampaignState {
  readonly organizationId: string | null;
  readonly featuredEventId: string | null;
  /**
   * True only when the organization has explicit HomepageSection rows. False
   * for the zero-row DEFAULT_SECTION_ORDER fallback and for a registry read
   * that failed (#1973: the featured event's page composes only an adopted
   * registry, never the compatibility default).
   */
  readonly adopted: boolean;
  readonly phase: ResolvedCampaignPhase | null;
  /** What `/` renders: the `home-` rows when any are planned, else every row (#1983). */
  readonly plan: readonly HomepageCampaignPlanEntry[];
  /** What the featured event's composed page renders: every row except `home-` rows. */
  readonly eventPlan: readonly HomepageCampaignPlanEntry[];
}

export type HomepageCampaignPlanEntry = Pick<
  ResolvedSection,
  'key' | 'type' | 'config'
>;

function databaseErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return 'unknown';
  }
  return String((error as { code: unknown }).code);
}

function anchorType(href: string): keyof typeof HOMEPAGE_ANCHOR_TYPES | null {
  const match = /^\/?#([^/?#]+)$/u.exec(href.trim());
  const fragment = match?.[1];
  return fragment && fragment in HOMEPAGE_ANCHOR_TYPES
    ? (fragment as keyof typeof HOMEPAGE_ANCHOR_TYPES)
    : null;
}

/** True only when a known homepage fragment survives the effective plan. */
export function isHomepageAnchorReady(
  href: string,
  plan: readonly HomepageCampaignPlanEntry[],
): boolean {
  const fragment = anchorType(href);
  if (!fragment) return false;
  const sectionType = HOMEPAGE_ANCHOR_TYPES[fragment];
  return plan.some((section) => section.type === sectionType);
}

function effectivePlan(
  snapshot: HomepageSectionSnapshot,
  overlay?: HomepageSectionVisibilityOverlay,
): readonly HomepageCampaignPlanEntry[] {
  return Object.freeze(
    planHomepage(
      applyHomepageSectionVisibility(snapshot, overlay),
      RENDERABLE,
    ).map((section) => Object.freeze({ ...section })),
  );
}

export async function resolveHomepageCampaignState(): Promise<ResolvedCampaignState> {
  const organization = await prisma.organization
    .findFirst({ select: { id: true, featuredEventId: true } })
    .catch((error: unknown) => {
      log.warn('homepage campaign organization load failed; using defaults', {
        code: databaseErrorCode(error),
      });
      return null;
    });

  const snapshot = await loadHomepageSectionSnapshot(organization?.id ?? null);
  const phase = await loadCampaignPhase({
    eventId: organization?.featuredEventId ?? null,
    isHomepageAnchorReady: ({ href, phase: candidate }) => {
      // #1983: the phase CTA renders on both / and the featured event page,
      // so its fragment must exist on each surface, not just somewhere in
      // the combined plan. Without home- rows both surfaces are the same plan.
      const surfaces = splitHomepagePlanBySurface(effectivePlan(snapshot, candidate));
      return (
        isHomepageAnchorReady(href, surfaces.home) &&
        isHomepageAnchorReady(href, surfaces.event)
      );
    },
  });
  const surfaces = splitHomepagePlanBySurface(
    effectivePlan(snapshot, phase ?? undefined),
  );

  return Object.freeze({
    organizationId: organization?.id ?? null,
    featuredEventId: organization?.featuredEventId ?? null,
    adopted: snapshot.status === 'adopted',
    phase,
    plan: surfaces.home,
    eventPlan: surfaces.event,
  });
}

/**
 * React request cache shared by the public layout and homepage Server
 * Component. Both consumers therefore observe the same phase object and the
 * same effective registry plan at a date boundary.
 */
export const loadHomepageCampaignState = cache(resolveHomepageCampaignState);
