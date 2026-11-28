/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Expose sponsors publicly only when paid is true or pipelineStage is explicitly COMMITTED or PAID.
 * Unpaid records with a missing stage or PROSPECT remain organizer-only, regardless of CRM fallback
 * behavior.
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
