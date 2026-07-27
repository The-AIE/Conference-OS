/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public sponsor visibility (#735, tightened after adversarial residual).
 *
 * Organizer deal board shows every EventSponsor pipeline stage. The public
 * sponsors wall / detail / search only show deals that have **explicitly**
 * committed or paid:
 * - `paid: true` → public (money received)
 * - `pipelineStage: COMMITTED | PAID` → public
 * - unpaid + null stage or PROSPECT → **organizer-only** (no silent
 *   COMMITTED inference on public marketing surfaces)
 *
 * CRM `resolvePipelineStage` may still treat unpaid+null as COMMITTED for
 * organizer views; public surfaces intentionally require an explicit stage.
 */

import type { Prisma } from '@prisma/client';
import type { CrmPipelineStageValue } from '@/lib/crm/local-core';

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
 *
 * Paid always wins. Unpaid deals need an explicit COMMITTED/PAID stage —
 * null/unknown/PROSPECT stay off the public wall (adversarial residual).
 */
export function isPublicEventSponsor(
  input: PublicSponsorVisibilityFields
): boolean {
  if (input.paid) return true;
  const stage = (input.pipelineStage ?? '').trim();
  return stage === 'COMMITTED' || stage === 'PAID';
}

/** Filter EventSponsor-like rows to public-visible ones. */
export function filterPublicEventSponsors<
  T extends PublicSponsorVisibilityFields,
>(sponsors: T[]): T[] {
  return sponsors.filter(isPublicEventSponsor);
}

/**
 * Prisma `where` fragment matching {@link isPublicEventSponsor}:
 * paid OR explicit COMMITTED/PAID stage.
 */
export function publicEventSponsorWhere(): Prisma.EventSponsorWhereInput {
  return {
    OR: [
      { paid: true },
      {
        pipelineStage: {
          in: ['COMMITTED', 'PAID'] as Array<'COMMITTED' | 'PAID'>,
        },
      },
    ],
  };
}
