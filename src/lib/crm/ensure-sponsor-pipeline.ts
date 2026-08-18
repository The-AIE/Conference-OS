/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Ensure the default sponsor_deal pipeline + seven frozen-enum stages exist
 * for one Organization. Shared by org-create and the CRM kernel P1 backfill.
 *
 * Resolves the *real* pipeline row (read-then-create, re-read on unique
 * conflict). Stage rows are keyed off that id — never off a synthesized
 * `crmpl_${organizationId}` id. A pipeline that already exists under a
 * different id still parents stages correctly.
 */

import type { CrmPipelineStage } from "@prisma/client";
import {
  CRM_PIPELINE_STAGE_KEYS,
  DEFAULT_SPONSOR_PIPELINE_KEY,
  DEFAULT_SPONSOR_PIPELINE_NAME,
  DEFAULT_SPONSOR_PIPELINE_SUBJECT_KEY,
  PIPELINE_STAGE_REGISTRY,
  type CrmPipelineStageKey,
} from "@/lib/crm/registry";

export type EnsureSponsorDealPipelineResult = {
  pipelineId: string;
  createdPipeline: boolean;
  createdStageKeys: CrmPipelineStageKey[];
  existingStageKeys: CrmPipelineStageKey[];
};

export type EnsureSponsorDealPipelineDb = {
  crmPipeline: {
    findUnique: (args: {
      where: {
        organizationId_key: { organizationId: string; key: string };
      };
      select: { id: true };
    }) => Promise<{ id: string } | null>;
    create: (args: {
      data: {
        organizationId: string;
        key: string;
        name: string;
        subjectKindKey: string;
      };
      select: { id: true };
    }) => Promise<{ id: string }>;
  };
  crmPipelineStageDef: {
    findMany: (args: {
      where: { pipelineId: string };
      select: { id: true; key: true };
    }) => Promise<Array<{ id: string; key: string }>>;
    create: (args: {
      data: {
        pipelineId: string;
        key: string;
        name: string;
        position: number;
        legacyStage: CrmPipelineStage;
      };
      select: { id: true; key: true };
    }) => Promise<{ id: string; key: string }>;
  };
};

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string })?.code === "P2002";
}

async function resolvePipelineId(
  db: EnsureSponsorDealPipelineDb,
  organizationId: string,
): Promise<{ id: string; created: boolean }> {
  const existing = await db.crmPipeline.findUnique({
    where: {
      organizationId_key: {
        organizationId,
        key: DEFAULT_SPONSOR_PIPELINE_KEY,
      },
    },
    select: { id: true },
  });
  if (existing) {
    return { id: existing.id, created: false };
  }

  try {
    const created = await db.crmPipeline.create({
      data: {
        organizationId,
        key: DEFAULT_SPONSOR_PIPELINE_KEY,
        name: DEFAULT_SPONSOR_PIPELINE_NAME,
        subjectKindKey: DEFAULT_SPONSOR_PIPELINE_SUBJECT_KEY,
      },
      select: { id: true },
    });
    return { id: created.id, created: true };
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }
    const raced = await db.crmPipeline.findUnique({
      where: {
        organizationId_key: {
          organizationId,
          key: DEFAULT_SPONSOR_PIPELINE_KEY,
        },
      },
      select: { id: true },
    });
    if (!raced) {
      throw error;
    }
    return { id: raced.id, created: false };
  }
}

/**
 * Idempotent. Safe under concurrent callers (unique on organizationId+key
 * and pipelineId+key; the loser of a create race re-reads the winner).
 */
export async function ensureSponsorDealPipeline(
  db: EnsureSponsorDealPipelineDb,
  organizationId: string,
): Promise<EnsureSponsorDealPipelineResult> {
  const pipeline = await resolvePipelineId(db, organizationId);
  const existingStages = await db.crmPipelineStageDef.findMany({
    where: { pipelineId: pipeline.id },
    select: { id: true, key: true },
  });
  const existingKeys = new Set(existingStages.map((row) => row.key));
  const createdStageKeys: CrmPipelineStageKey[] = [];
  const existingStageKeys: CrmPipelineStageKey[] = [];

  for (const stageKey of CRM_PIPELINE_STAGE_KEYS) {
    if (existingKeys.has(stageKey)) {
      existingStageKeys.push(stageKey);
      continue;
    }
    const def = PIPELINE_STAGE_REGISTRY[stageKey];
    try {
      await db.crmPipelineStageDef.create({
        data: {
          pipelineId: pipeline.id,
          key: stageKey,
          name: def.name,
          position: def.position,
          legacyStage: def.enumValue,
        },
        select: { id: true, key: true },
      });
      createdStageKeys.push(stageKey);
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      existingStageKeys.push(stageKey);
    }
  }

  return {
    pipelineId: pipeline.id,
    createdPipeline: pipeline.created,
    createdStageKeys,
    existingStageKeys,
  };
}
