/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CRM kernel P1 companion-column backfill + sponsor_deal seed.
 *
 * Pure planning and the apply loop live here so the CLI script and the
 * unit tests share one implementation. Writes are batched (cursor pages
 * of ids) so a large table is never locked in a single statement.
 */

import {
  ensureSponsorDealPipeline,
  type EnsureSponsorDealPipelineDb,
  type EnsureSponsorDealPipelineResult,
} from "@/lib/crm/ensure-sponsor-pipeline";
import {
  CRM_PIPELINE_STAGE_KEYS,
  DEFAULT_SPONSOR_PIPELINE_KEY,
  isLegacySubjectKind,
  toSubjectKindKey,
  type CrmSubjectKindKey,
} from "@/lib/crm/registry";

export const DEFAULT_BACKFILL_BATCH_SIZE = 200;

/** Stable AuditLog action — the durable, queryable completion receipt. */
export const CRM_KERNEL_P1_RECEIPT_ACTION = "crm.kernel_p1.backfill.complete";
export const CRM_KERNEL_P1_RECEIPT_ENTITY_TYPE = "migration";
export const CRM_KERNEL_P1_RECEIPT_ENTITY_ID =
  "20260817210000_crm_kernel_p1_subject_registry";
export const CRM_KERNEL_P1_RECEIPT_ACTOR_ID = "backfill-crm-kernel-p1";

export type CompanionTargetId =
  | "CrmContactLink"
  | "CrmContactCollision"
  | "CrmNote"
  | "CrmTask"
  | "CrmTagAssignment"
  | "CrmActivity"
  | "SupportCase"
  | "CrmDeliverableTemplate"
  | "CrmDeliverable";

export type CompanionTarget = {
  table: CompanionTargetId;
  destColumn: string;
  sourceColumn: string;
  sourceNullable: boolean;
};

export const COMPANION_BACKFILL_TARGETS: readonly CompanionTarget[] = [
  {
    table: "CrmContactLink",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: false,
  },
  {
    table: "CrmContactCollision",
    destColumn: "incomingSubjectKindKey",
    sourceColumn: "incomingSubjectKind",
    sourceNullable: false,
  },
  {
    table: "CrmNote",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: false,
  },
  {
    table: "CrmTask",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: false,
  },
  {
    table: "CrmTagAssignment",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: false,
  },
  {
    table: "CrmActivity",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: false,
  },
  {
    table: "SupportCase",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: true,
  },
  {
    table: "CrmDeliverableTemplate",
    destColumn: "appliesToRoleKey",
    sourceColumn: "appliesToRole",
    sourceNullable: true,
  },
  {
    table: "CrmDeliverable",
    destColumn: "subjectKindKey",
    sourceColumn: "subjectKind",
    sourceNullable: false,
  },
] as const;

export function parseCrmKernelP1BackfillArgs(argv: string[]): {
  apply: boolean;
  dryRun: boolean;
  batchSize: number;
} {
  const apply = argv.includes("--apply");
  let batchSize = DEFAULT_BACKFILL_BATCH_SIZE;
  for (const arg of argv) {
    if (arg.startsWith("--batch-size=")) {
      const parsed = Number.parseInt(arg.slice("--batch-size=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        batchSize = parsed;
      }
    }
  }
  return { apply, dryRun: !apply, batchSize };
}

export type CompanionRow = {
  id: string;
  source: string | null;
  dest: string | null;
};

export type CompanionStore = {
  findMany: (args: {
    where: Record<string, unknown>;
    select: { id: true } & Record<string, true>;
    take: number;
  }) => Promise<Array<Record<string, unknown>>>;
  count: (args: { where: Record<string, unknown> }) => Promise<number>;
  updateMany: (args: {
    where: { id: { in: string[] } };
    data: Record<string, string>;
  }) => Promise<{ count: number }>;
};

export type CompanionBackfillDb = {
  crmContactLink: CompanionStore;
  crmContactCollision: CompanionStore;
  crmNote: CompanionStore;
  crmTask: CompanionStore;
  crmTagAssignment: CompanionStore;
  crmActivity: CompanionStore;
  supportCase: CompanionStore;
  crmDeliverableTemplate: CompanionStore;
  crmDeliverable: CompanionStore;
};

const TABLE_TO_MODEL: Record<CompanionTargetId, keyof CompanionBackfillDb> = {
  CrmContactLink: "crmContactLink",
  CrmContactCollision: "crmContactCollision",
  CrmNote: "crmNote",
  CrmTask: "crmTask",
  CrmTagAssignment: "crmTagAssignment",
  CrmActivity: "crmActivity",
  SupportCase: "supportCase",
  CrmDeliverableTemplate: "crmDeliverableTemplate",
  CrmDeliverable: "crmDeliverable",
};

export function companionNullWhere(target: CompanionTarget): Record<string, unknown> {
  const destNull = { [target.destColumn]: null };
  if (!target.sourceNullable) {
    return destNull;
  }
  return {
    AND: [destNull, { [target.sourceColumn]: { not: null } }],
  };
}

export function keyFromFrozenEnum(value: string | null): CrmSubjectKindKey | null {
  if (value && isLegacySubjectKind(value)) {
    return toSubjectKindKey(value);
  }
  return null;
}

export type CompanionCount = {
  table: CompanionTargetId;
  destColumn: string;
  remainingNulls: number;
};

export async function countCompanionNulls(
  db: CompanionBackfillDb,
): Promise<CompanionCount[]> {
  const counts: CompanionCount[] = [];
  for (const target of COMPANION_BACKFILL_TARGETS) {
    const store = db[TABLE_TO_MODEL[target.table]];
    const remainingNulls = await store.count({
      where: companionNullWhere(target),
    });
    counts.push({
      table: target.table,
      destColumn: target.destColumn,
      remainingNulls,
    });
  }
  return counts;
}

export async function applyCompanionBackfill(
  db: CompanionBackfillDb,
  batchSize: number,
): Promise<{ table: CompanionTargetId; updated: number }[]> {
  const results: { table: CompanionTargetId; updated: number }[] = [];
  for (const target of COMPANION_BACKFILL_TARGETS) {
    const store = db[TABLE_TO_MODEL[target.table]];
    let updated = 0;
    for (;;) {
      const rows = await store.findMany({
        where: companionNullWhere(target),
        select: { id: true, [target.sourceColumn]: true },
        take: batchSize,
      });
      if (rows.length === 0) {
        break;
      }
      const byKey = new Map<CrmSubjectKindKey, string[]>();
      for (const row of rows) {
        const source = row[target.sourceColumn];
        const key = keyFromFrozenEnum(
          typeof source === "string" ? source : null,
        );
        if (!key) {
          continue;
        }
        const bucket = byKey.get(key) ?? [];
        bucket.push(String(row.id));
        byKey.set(key, bucket);
      }
      if (byKey.size === 0) {
        break;
      }
      for (const [key, ids] of byKey) {
        const result = await store.updateMany({
          where: { id: { in: ids } },
          data: { [target.destColumn]: key },
        });
        updated += result.count;
      }
    }
    results.push({ table: target.table, updated });
  }
  return results;
}

export type OrganizationPipelineState = {
  id: string;
  pipelineId: string | null;
  stageKeys: string[];
};

export type PipelineSeedCounts = {
  organizations: number;
  missingPipelines: number;
  missingStages: number;
};

export function summarizePipelineSeed(
  orgs: OrganizationPipelineState[],
): PipelineSeedCounts {
  let missingPipelines = 0;
  let missingStages = 0;
  for (const org of orgs) {
    if (!org.pipelineId) {
      missingPipelines += 1;
      missingStages += CRM_PIPELINE_STAGE_KEYS.length;
      continue;
    }
    const have = new Set(org.stageKeys);
    for (const key of CRM_PIPELINE_STAGE_KEYS) {
      if (!have.has(key)) {
        missingStages += 1;
      }
    }
  }
  return {
    organizations: orgs.length,
    missingPipelines,
    missingStages,
  };
}

export type PipelineSeedDb = EnsureSponsorDealPipelineDb & {
  organization: {
    findMany: (args: {
      select: { id: true };
    }) => Promise<Array<{ id: string }>>;
  };
  crmPipeline: EnsureSponsorDealPipelineDb["crmPipeline"] & {
    findMany: (args: {
      where: { key: string };
      select: { id: true; organizationId: true };
    }) => Promise<Array<{ id: string; organizationId: string }>>;
  };
  crmPipelineStageDef: EnsureSponsorDealPipelineDb["crmPipelineStageDef"] & {
    findMany: (args: {
      where: { pipelineId: { in: string[] } };
      select: { pipelineId: true; key: true };
    }) => Promise<Array<{ pipelineId: string; key: string }>>;
  };
};

export async function collectOrganizationPipelineState(
  db: PipelineSeedDb,
): Promise<OrganizationPipelineState[]> {
  const orgs = await db.organization.findMany({ select: { id: true } });
  const pipelines = await db.crmPipeline.findMany({
    where: { key: DEFAULT_SPONSOR_PIPELINE_KEY },
    select: { id: true, organizationId: true },
  });
  const pipelineByOrg = new Map(
    pipelines.map((row) => [row.organizationId, row.id]),
  );
  const pipelineIds = pipelines.map((row) => row.id);
  const stages =
    pipelineIds.length === 0
      ? []
      : await db.crmPipelineStageDef.findMany({
          where: { pipelineId: { in: pipelineIds } },
          select: { pipelineId: true, key: true },
        });
  const stagesByPipeline = new Map<string, string[]>();
  for (const stage of stages) {
    const list = stagesByPipeline.get(stage.pipelineId) ?? [];
    list.push(stage.key);
    stagesByPipeline.set(stage.pipelineId, list);
  }
  return orgs.map((org) => {
    const pipelineId = pipelineByOrg.get(org.id) ?? null;
    return {
      id: org.id,
      pipelineId,
      stageKeys: pipelineId ? (stagesByPipeline.get(pipelineId) ?? []) : [],
    };
  });
}

export async function applyPipelineSeed(
  db: PipelineSeedDb,
): Promise<{
  createdPipelines: number;
  createdStages: number;
  results: EnsureSponsorDealPipelineResult[];
}> {
  const orgs = await db.organization.findMany({ select: { id: true } });
  const results: EnsureSponsorDealPipelineResult[] = [];
  let createdPipelines = 0;
  let createdStages = 0;
  for (const org of orgs) {
    const result = await ensureSponsorDealPipeline(db, org.id);
    results.push(result);
    if (result.createdPipeline) {
      createdPipelines += 1;
    }
    createdStages += result.createdStageKeys.length;
  }
  return { createdPipelines, createdStages, results };
}

export type KernelP1Receipt = {
  kind: "crm-kernel-p1-backfill";
  migration: typeof CRM_KERNEL_P1_RECEIPT_ENTITY_ID;
  completedAt: string;
  mode: "apply" | "dry-run";
  companion: CompanionCount[];
  pipelines: PipelineSeedCounts;
  written: {
    companionUpdated: number;
    pipelinesCreated: number;
    stagesCreated: number;
    receiptRowId: string | null;
  };
  complete: boolean;
};

export function buildKernelP1Receipt(input: {
  mode: "apply" | "dry-run";
  companion: CompanionCount[];
  pipelines: PipelineSeedCounts;
  companionUpdated: number;
  pipelinesCreated: number;
  stagesCreated: number;
  receiptRowId: string | null;
  completedAt?: string;
}): KernelP1Receipt {
  const remainingNulls = input.companion.reduce(
    (sum, row) => sum + row.remainingNulls,
    0,
  );
  const complete =
    input.mode === "apply" &&
    remainingNulls === 0 &&
    input.pipelines.missingPipelines === 0 &&
    input.pipelines.missingStages === 0;
  return {
    kind: "crm-kernel-p1-backfill",
    migration: CRM_KERNEL_P1_RECEIPT_ENTITY_ID,
    completedAt: input.completedAt ?? new Date().toISOString(),
    mode: input.mode,
    companion: input.companion,
    pipelines: input.pipelines,
    written: {
      companionUpdated: input.companionUpdated,
      pipelinesCreated: input.pipelinesCreated,
      stagesCreated: input.stagesCreated,
      receiptRowId: input.receiptRowId,
    },
    complete,
  };
}

export type ReceiptDb = {
  auditLog: {
    create: (args: {
      data: {
        actorType: "SYSTEM";
        actorId: string;
        action: string;
        entityType: string;
        entityId: string;
        diff: KernelP1Receipt;
      };
    }) => Promise<{ id: string }>;
    findFirst: (args: {
      where: { action: string; entityId: string };
      orderBy: { createdAt: "desc" };
      select: { id: true; createdAt: true; diff: true };
    }) => Promise<{
      id: string;
      createdAt: Date;
      diff: unknown;
    } | null>;
  };
};

export async function writeKernelP1Receipt(
  db: ReceiptDb,
  receipt: KernelP1Receipt,
): Promise<string> {
  const row = await db.auditLog.create({
    data: {
      actorType: "SYSTEM",
      actorId: CRM_KERNEL_P1_RECEIPT_ACTOR_ID,
      action: CRM_KERNEL_P1_RECEIPT_ACTION,
      entityType: CRM_KERNEL_P1_RECEIPT_ENTITY_TYPE,
      entityId: CRM_KERNEL_P1_RECEIPT_ENTITY_ID,
      diff: receipt,
    },
  });
  return row.id;
}

export type KernelP1BackfillDb = CompanionBackfillDb &
  PipelineSeedDb &
  ReceiptDb;

export async function runCrmKernelP1Backfill(
  db: KernelP1BackfillDb,
  options: { apply: boolean; batchSize?: number },
): Promise<KernelP1Receipt> {
  const batchSize = options.batchSize ?? DEFAULT_BACKFILL_BATCH_SIZE;
  const beforeCompanion = await countCompanionNulls(db);
  const beforePipelines = summarizePipelineSeed(
    await collectOrganizationPipelineState(db),
  );

  if (!options.apply) {
    return buildKernelP1Receipt({
      mode: "dry-run",
      companion: beforeCompanion,
      pipelines: beforePipelines,
      companionUpdated: 0,
      pipelinesCreated: 0,
      stagesCreated: 0,
      receiptRowId: null,
    });
  }

  const companionWrites = await applyCompanionBackfill(db, batchSize);
  const companionUpdated = companionWrites.reduce(
    (sum, row) => sum + row.updated,
    0,
  );
  const seed = await applyPipelineSeed(db);

  const afterCompanion = await countCompanionNulls(db);
  const afterPipelines = summarizePipelineSeed(
    await collectOrganizationPipelineState(db),
  );
  const draft = buildKernelP1Receipt({
    mode: "apply",
    companion: afterCompanion,
    pipelines: afterPipelines,
    companionUpdated,
    pipelinesCreated: seed.createdPipelines,
    stagesCreated: seed.createdStages,
    receiptRowId: null,
  });
  const receiptRowId = await writeKernelP1Receipt(db, draft);
  return { ...draft, written: { ...draft.written, receiptRowId } };
}

export function isKernelP1BackfillComplete(receipt: KernelP1Receipt): boolean {
  return receipt.complete;
}
