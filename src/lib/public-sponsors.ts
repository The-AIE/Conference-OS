/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public sponsor visibility (#735).
 *
 * Organizer deal board shows every EventSponsor pipeline stage. The public
 * sponsors wall / detail / search only show sponsors that have committed
 * (COMMITTED) or paid (PAID). PROSPECTs stay organizer-only until they
 * commit.
 *
 * Effective stage uses the same resolution as CRM (`resolvePipelineStage`):
 * paid → PAID; else explicit PROSPECT/COMMITTED; else COMMITTED when a tier
 * is assigned.
 */

import {
  resolvePipelineStage,
  type CrmPipelineStageValue,
} from '@/lib/crm/local-core';

/** Stages that may appear on public marketing surfaces. */
export const PUBLIC_SPONSOR_PIPELINE_STAGES = ['COMMITTED', 'PAID'] as const;

export type PublicSponsorPipelineStage =
  (typeof PUBLIC_SPONSOR_PIPELINE_STAGES)[number];

export type PublicSponsorVisibilityFields = {
  paid: boolean;
  pipelineStage?: string | null;
};

/** True when an effective CRM stage is public (COMMITTED or PAID). */
export function isPublicSponsorPipelineStage(
  stage: CrmPipelineStageValue
): stage is PublicSponsorPipelineStage {
  return stage === 'COMMITTED' || stage === 'PAID';
}

/**
 * Pure predicate: should this EventSponsor appear on public sponsor pages?
 * Uses `resolvePipelineStage` so null stage + paid/unpaid matches organizer.
 */
export function isPublicEventSponsor(
  input: PublicSponsorVisibilityFields
): boolean {
  return isPublicSponsorPipelineStage(
    resolvePipelineStage({
      paid: input.paid,
      pipelineStage: input.pipelineStage,
    })
  );
}

/** Filter EventSponsor-like rows to public-visible ones. */
export function filterPublicEventSponsors<
  T extends PublicSponsorVisibilityFields,
>(sponsors: T[]): T[] {
  return sponsors.filter(isPublicEventSponsor);
}

/**
 * Prisma `where` fragment that matches the pure predicate for list queries.
 * Exclude unpaid PROSPECTs; everything else is public (paid always; unpaid
 * null/COMMITTED/PAID-stage resolves to COMMITTED or PAID).
 */
export function publicEventSponsorWhere() {
  return {
    NOT: {
      AND: [{ paid: false }, { pipelineStage: 'PROSPECT' as const }],
    },
  };
}
