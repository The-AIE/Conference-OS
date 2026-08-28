/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import type { CrmPipelineStage } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import { getSiteOrganizationId } from "@/lib/crm/contact-spine";
import { ensureSponsorDealPipeline } from "@/lib/crm/ensure-sponsor-pipeline";
import { resolvePipelineStage } from "@/lib/crm/local-core";
import { invokePipelineStageTransition } from "@/lib/crm/pipeline-hooks";
import {
  DEFAULT_SPONSOR_PIPELINE_KEY,
  PIPELINE_STAGE_ENUM_TO_KEY,
  toPipelineStageKey,
} from "@/lib/crm/registry";

const log = createLogger("crm-sponsor-pipeline");

export const SPONSOR_PIPELINE_ERROR_MESSAGES = {
  siteOrganizationRequired:
    "CRM sponsor pipeline requires a site organization",
  pipelineNotConfigured: "CRM sponsor pipeline is not configured",
  sponsorDealNotFound: "Sponsor deal not found",
  invalidStage: "Invalid pipeline stage",
  invalidAmount: "Invalid pipeline amount",
  invalidExpectedCloseDate: "Invalid expected close date",
} as const;

export type SponsorPipelineUserError =
  (typeof SPONSOR_PIPELINE_ERROR_MESSAGES)[keyof typeof SPONSOR_PIPELINE_ERROR_MESSAGES];

const SPONSOR_PIPELINE_USER_ERROR_SET = new Set<string>(
  Object.values(SPONSOR_PIPELINE_ERROR_MESSAGES),
);

/** Preserve actionable service errors without coupling callers to literals. */
export function isSponsorPipelineUserError(
  message: string,
): message is SponsorPipelineUserError {
  return SPONSOR_PIPELINE_USER_ERROR_SET.has(message);
}

export const SPONSOR_PIPELINE_UNMATCHED_BUCKET = {
  key: "unmatched_legacy_stage",
  name: "Needs stage mapping",
} as const;

export interface SponsorPipelineStageDto {
  id: string;
  key: string;
  name: string;
  position: number;
  legacyStage: CrmPipelineStage | null;
}

export interface SponsorPipelineDto {
  id: string;
  organizationId: string;
  key: string;
  stages: SponsorPipelineStageDto[];
}

export interface SponsorPipelineDealStageSource {
  id: string;
  paid: boolean;
  pipelineStage: CrmPipelineStage | null;
  pipelineStageId: string | null;
  pipelineStageDef: {
    id: string;
    key: string;
    pipelineId: string;
  } | null;
}

export interface SponsorPipelineStageMutation {
  eventSponsorId: string;
  stage: string;
  stageDefinitionId: string;
  paid: boolean;
  previousStage: string;
  amountCents: number | null;
  expectedCloseAt: Date | null;
}

async function findSponsorPipeline(
  organizationId: string,
): Promise<SponsorPipelineDto | null> {
  return prisma.crmPipeline.findUnique({
    where: {
      organizationId_key: {
        organizationId,
        key: DEFAULT_SPONSOR_PIPELINE_KEY,
      },
    },
    select: {
      id: true,
      organizationId: true,
      key: true,
      stages: {
        select: {
          id: true,
          key: true,
          name: true,
          position: true,
          legacyStage: true,
        },
        orderBy: [{ position: "asc" }, { key: "asc" }],
      },
    },
  });
}

/**
 * Load the site organization's actual sponsor pipeline and stage row IDs.
 * Reads may repair a missing seed; dry-run callers disable that write.
 */
export async function loadSponsorPipeline(input?: {
  ensureIfMissing?: boolean;
}): Promise<SponsorPipelineDto> {
  const organizationId = await getSiteOrganizationId();
  if (!organizationId) {
    throw new Error(
      SPONSOR_PIPELINE_ERROR_MESSAGES.siteOrganizationRequired,
    );
  }

  let pipeline = await findSponsorPipeline(organizationId);
  if (!pipeline && input?.ensureIfMissing !== false) {
    await ensureSponsorDealPipeline(prisma, organizationId);
    pipeline = await findSponsorPipeline(organizationId);
  }
  if (!pipeline) {
    throw new Error(SPONSOR_PIPELINE_ERROR_MESSAGES.pipelineNotConfigured);
  }
  return pipeline;
}

function isLegacyStageToken(value: string): value is CrmPipelineStage {
  return Object.hasOwn(PIPELINE_STAGE_ENUM_TO_KEY, value);
}

/** Uppercase seeded enum values are compatibility aliases, never membership. */
export function canonicalSponsorStageKey(value: string): string {
  const raw = value.trim();
  return isLegacyStageToken(raw)
    ? PIPELINE_STAGE_ENUM_TO_KEY[raw]
    : raw;
}

/**
 * Prefer a relation only when it belongs to the loaded sponsor pipeline.
 * A stale or foreign relation is ignored in favor of the paid-wins legacy path.
 */
export function resolveSponsorDealStageKey(
  deal: SponsorPipelineDealStageSource,
  pipeline: Pick<SponsorPipelineDto, "id">,
): string {
  if (
    deal.pipelineStageDef &&
    deal.pipelineStageDef.pipelineId === pipeline.id
  ) {
    return deal.pipelineStageDef.key;
  }

  if (deal.pipelineStageId || deal.pipelineStageDef) {
    log.warn("Ignoring sponsor deal stage relation outside sponsor pipeline", {
      eventSponsorId: deal.id,
      pipelineStageId: deal.pipelineStageId,
      relatedPipelineId: deal.pipelineStageDef?.pipelineId ?? null,
      expectedPipelineId: pipeline.id,
    });
  }

  return toPipelineStageKey(
    resolvePipelineStage({
      paid: deal.paid,
      pipelineStage: deal.pipelineStage,
    }),
  );
}

export interface GroupedSponsorPipelineDeals<
  T extends { id: string; stage: string },
> {
  columns: Record<string, T[]>;
  unmatched: {
    key: typeof SPONSOR_PIPELINE_UNMATCHED_BUCKET.key;
    name: typeof SPONSOR_PIPELINE_UNMATCHED_BUCKET.name;
    deals: T[];
  };
}

/** Build ordered board buckets and retain every unconfigured legacy deal. */
export function groupSponsorPipelineDeals<
  T extends { id: string; stage: string },
>(
  stages: readonly SponsorPipelineStageDto[],
  deals: readonly T[],
): GroupedSponsorPipelineDeals<T> {
  const columns: Record<string, T[]> = Object.fromEntries(
    stages.map((stage) => [stage.key, [] as T[]]),
  );
  const unmatched: T[] = [];
  for (const deal of deals) {
    const column = columns[deal.stage];
    if (column) {
      column.push(deal);
    } else {
      unmatched.push(deal);
      log.warn("Sponsor deal legacy stage has no pipeline column", {
        eventSponsorId: deal.id,
        stageKey: deal.stage,
      });
    }
  }
  return {
    columns,
    unmatched: {
      ...SPONSOR_PIPELINE_UNMATCHED_BUCKET,
      deals: unmatched,
    },
  };
}

/**
 * Shared validate-and-persist path for organizer and MCP stage moves.
 * The deal is event-scoped before any optional pipeline-repair write occurs.
 */
export async function persistSponsorPipelineStage(input: {
  eventId: string;
  eventSponsorId: string;
  stage: string;
  amountCents?: number | null;
  expectedCloseAt?: Date | null;
  dryRun: boolean;
}): Promise<SponsorPipelineStageMutation> {
  if (
    input.amountCents != null &&
    (!Number.isFinite(input.amountCents) || input.amountCents < 0)
  ) {
    throw new Error(SPONSOR_PIPELINE_ERROR_MESSAGES.invalidAmount);
  }
  if (
    input.expectedCloseAt instanceof Date &&
    Number.isNaN(input.expectedCloseAt.getTime())
  ) {
    throw new Error(
      SPONSOR_PIPELINE_ERROR_MESSAGES.invalidExpectedCloseDate,
    );
  }

  const deal = await prisma.eventSponsor.findFirst({
    where: { id: input.eventSponsorId, eventId: input.eventId },
    select: {
      id: true,
      paid: true,
      pipelineStage: true,
      pipelineStageId: true,
      pipelineAmountCents: true,
      expectedCloseAt: true,
      pipelineStageDef: {
        select: { id: true, key: true, pipelineId: true },
      },
    },
  });
  if (!deal) {
    throw new Error(SPONSOR_PIPELINE_ERROR_MESSAGES.sponsorDealNotFound);
  }

  const pipeline = await loadSponsorPipeline({
    ensureIfMissing: !input.dryRun,
  });
  const destinationKey = canonicalSponsorStageKey(input.stage);
  const destination = pipeline.stages.find(
    (stage) => stage.key === destinationKey,
  );
  if (!destination) {
    throw new Error(SPONSOR_PIPELINE_ERROR_MESSAGES.invalidStage);
  }

  const previousStage = resolveSponsorDealStageKey(deal, pipeline);
  const effects = invokePipelineStageTransition({
    fromKey: previousStage,
    toKey: destination.key,
  });
  const paid = effects.paid === true;
  const amountCents =
    input.amountCents !== undefined
      ? input.amountCents
      : deal.pipelineAmountCents;
  const expectedCloseAt =
    input.expectedCloseAt !== undefined
      ? input.expectedCloseAt
      : deal.expectedCloseAt;

  if (!input.dryRun) {
    await prisma.eventSponsor.update({
      where: { id: deal.id },
      data: {
        pipelineStageId: destination.id,
        pipelineStage: destination.legacyStage,
        paid,
        ...(input.amountCents !== undefined
          ? { pipelineAmountCents: input.amountCents }
          : {}),
        ...(input.expectedCloseAt !== undefined
          ? { expectedCloseAt: input.expectedCloseAt }
          : {}),
      },
    });
  }

  return {
    eventSponsorId: deal.id,
    stage: destination.key,
    stageDefinitionId: destination.id,
    paid,
    previousStage,
    amountCents,
    expectedCloseAt,
  };
}
