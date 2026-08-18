/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { ensureSponsorDealPipeline } from "../../src/lib/crm/ensure-sponsor-pipeline";
import {
  COMPANION_BACKFILL_TARGETS,
  parseCrmKernelP1BackfillArgs,
  runCrmKernelP1Backfill,
  summarizePipelineSeed,
  type CompanionStore,
  type KernelP1BackfillDb,
} from "../../src/lib/crm/kernel-p1-backfill";
import {
  CRM_PIPELINE_STAGE_KEYS,
  defaultSponsorPipelineId,
} from "../../src/lib/crm/registry";

type Row = Record<string, unknown> & { id: string };

function makeCompanionStore(rows: Row[]): CompanionStore & { rows: Row[] } {
  return {
    rows,
    async findMany({ where, take }) {
      return rows.filter((row) => matchesWhere(row, where)).slice(0, take);
    },
    async count({ where }) {
      return rows.filter((row) => matchesWhere(row, where)).length;
    },
    async updateMany({ where, data }) {
      const ids = new Set(where.id.in);
      let count = 0;
      for (const row of rows) {
        if (ids.has(row.id)) {
          Object.assign(row, data);
          count += 1;
        }
      }
      return { count };
    },
  };
}

function matchesWhere(row: Row, where: Record<string, unknown>): boolean {
  if (where.AND && Array.isArray(where.AND)) {
    return where.AND.every((part) =>
      matchesWhere(row, part as Record<string, unknown>),
    );
  }
  for (const [key, expected] of Object.entries(where)) {
    if (key === "AND") continue;
    if (
      expected &&
      typeof expected === "object" &&
      "not" in (expected as object)
    ) {
      if (row[key] === (expected as { not: unknown }).not) return false;
      continue;
    }
    if (row[key] !== expected) return false;
  }
  return true;
}

type PipelineRow = {
  id: string;
  organizationId: string;
  key: string;
  name: string;
  subjectKindKey: string;
};

type StageRow = {
  id: string;
  pipelineId: string;
  key: string;
  name: string;
  position: number;
  legacyStage: string;
};

function makeFakeDb(seed: {
  companion?: Partial<Record<string, Row[]>>;
  organizations?: Array<{ id: string }>;
  pipelines?: PipelineRow[];
  stages?: StageRow[];
}): KernelP1BackfillDb & {
  _pipelines: PipelineRow[];
  _stages: StageRow[];
  _receipts: Array<{ id: string; action: string; diff: unknown }>;
  _writes: { companion: number; pipelines: number; stages: number; receipts: number };
} {
  const writes = { companion: 0, pipelines: 0, stages: 0, receipts: 0 };
  const pipelines = [...(seed.pipelines ?? [])];
  const stages = [...(seed.stages ?? [])];
  const receipts: Array<{ id: string; action: string; diff: unknown }> = [];

  const wrapCompanion = (rows: Row[]): CompanionStore => {
    const store = makeCompanionStore(rows);
    return {
      findMany: store.findMany,
      count: store.count,
      async updateMany(args) {
        const result = await store.updateMany(args);
        writes.companion += result.count;
        return result;
      },
    };
  };

  const companion = seed.companion ?? {};

  return {
    _pipelines: pipelines,
    _stages: stages,
    _receipts: receipts,
    _writes: writes,
    crmContactLink: wrapCompanion(companion.CrmContactLink ?? []),
    crmContactCollision: wrapCompanion(companion.CrmContactCollision ?? []),
    crmNote: wrapCompanion(companion.CrmNote ?? []),
    crmTask: wrapCompanion(companion.CrmTask ?? []),
    crmTagAssignment: wrapCompanion(companion.CrmTagAssignment ?? []),
    crmActivity: wrapCompanion(companion.CrmActivity ?? []),
    supportCase: wrapCompanion(companion.SupportCase ?? []),
    crmDeliverableTemplate: wrapCompanion(
      companion.CrmDeliverableTemplate ?? [],
    ),
    crmDeliverable: wrapCompanion(companion.CrmDeliverable ?? []),
    organization: {
      async findMany() {
        return seed.organizations ?? [];
      },
    },
    crmPipeline: {
      async findUnique({ where }) {
        return (
          pipelines.find(
            (row) =>
              row.organizationId === where.organizationId_key.organizationId &&
              row.key === where.organizationId_key.key,
          ) ?? null
        );
      },
      async findMany({ where }) {
        return pipelines.filter((row) => row.key === where.key);
      },
      async create({ data, select: _select }) {
        const row: PipelineRow = {
          id: `generated-${pipelines.length + 1}`,
          organizationId: data.organizationId,
          key: data.key,
          name: data.name,
          subjectKindKey: data.subjectKindKey,
        };
        pipelines.push(row);
        writes.pipelines += 1;
        return { id: row.id };
      },
    },
    crmPipelineStageDef: {
      async findMany({ where }) {
        if ("pipelineId" in where && typeof where.pipelineId === "string") {
          return stages.filter((row) => row.pipelineId === where.pipelineId);
        }
        if (
          "pipelineId" in where &&
          where.pipelineId &&
          typeof where.pipelineId === "object" &&
          "in" in where.pipelineId
        ) {
          const ids = new Set(where.pipelineId.in);
          return stages.filter((row) => ids.has(row.pipelineId));
        }
        return stages;
      },
      async create({ data }) {
        const row: StageRow = {
          id: `stage-${data.pipelineId}-${data.key}`,
          pipelineId: data.pipelineId,
          key: data.key,
          name: data.name,
          position: data.position,
          legacyStage: data.legacyStage,
        };
        stages.push(row);
        writes.stages += 1;
        return { id: row.id, key: row.key };
      },
    },
    auditLog: {
      async create({ data }) {
        const row = { id: `receipt-${receipts.length + 1}`, ...data };
        receipts.push(row);
        writes.receipts += 1;
        return { id: row.id };
      },
      async findFirst({ where }) {
        const match = [...receipts]
          .reverse()
          .find((row) => row.action === where.action);
        if (!match) return null;
        return { id: match.id, createdAt: new Date(), diff: match.diff };
      },
    },
  };
}

describe("CRM kernel P1 backfill", () => {
  it("defaults to dry-run unless --apply is passed", () => {
    expect(parseCrmKernelP1BackfillArgs([])).toMatchObject({
      apply: false,
      dryRun: true,
    });
    expect(parseCrmKernelP1BackfillArgs(["--apply"])).toMatchObject({
      apply: true,
      dryRun: false,
    });
    expect(
      parseCrmKernelP1BackfillArgs(["--apply", "--batch-size=25"]),
    ).toMatchObject({ batchSize: 25 });
  });

  it("dry-run reports per-table counts and writes nothing", async () => {
    const db = makeFakeDb({
      companion: {
        CrmContactLink: [
          { id: "l1", subjectKind: "EVENT_SPONSOR", subjectKindKey: null },
        ],
        CrmNote: [{ id: "n1", subjectKind: "SPEAKER", subjectKindKey: null }],
      },
      organizations: [{ id: "org-1" }],
    });

    const receipt = await runCrmKernelP1Backfill(db, { apply: false });

    expect(receipt.mode).toBe("dry-run");
    expect(receipt.complete).toBe(false);
    expect(receipt.written).toEqual({
      companionUpdated: 0,
      pipelinesCreated: 0,
      stagesCreated: 0,
      receiptRowId: null,
    });
    const linkCount = receipt.companion.find(
      (row) => row.table === "CrmContactLink",
    );
    expect(linkCount?.remainingNulls).toBe(1);
    const noteCount = receipt.companion.find((row) => row.table === "CrmNote");
    expect(noteCount?.remainingNulls).toBe(1);
    expect(receipt.pipelines).toEqual({
      organizations: 1,
      missingPipelines: 1,
      missingStages: 7,
    });
    expect(db._writes).toEqual({
      companion: 0,
      pipelines: 0,
      stages: 0,
      receipts: 0,
    });
    expect(COMPANION_BACKFILL_TARGETS).toHaveLength(9);
  });

  it("re-running apply is a no-op on counts (idempotence)", async () => {
    const db = makeFakeDb({
      companion: {
        CrmContactLink: [
          { id: "l1", subjectKind: "EVENT_SPONSOR", subjectKindKey: null },
          { id: "l2", subjectKind: "SPEAKER", subjectKindKey: "speaker" },
        ],
        SupportCase: [
          { id: "s1", subjectKind: "VENDOR", subjectKindKey: null },
          { id: "s2", subjectKind: null, subjectKindKey: null },
        ],
      },
      organizations: [{ id: "org-1" }],
    });

    const first = await runCrmKernelP1Backfill(db, { apply: true });
    expect(first.mode).toBe("apply");
    expect(first.complete).toBe(true);
    expect(first.written.companionUpdated).toBe(2);
    expect(first.written.pipelinesCreated).toBe(1);
    expect(first.written.stagesCreated).toBe(7);
    expect(first.written.receiptRowId).toBeTruthy();
    expect(first.companion.every((row) => row.remainingNulls === 0)).toBe(true);
    expect(first.pipelines).toEqual({
      organizations: 1,
      missingPipelines: 0,
      missingStages: 0,
    });

    const writesAfterFirst = { ...db._writes };
    const second = await runCrmKernelP1Backfill(db, { apply: true });
    expect(second.complete).toBe(true);
    expect(second.written.companionUpdated).toBe(0);
    expect(second.written.pipelinesCreated).toBe(0);
    expect(second.written.stagesCreated).toBe(0);
    expect(db._writes.companion).toBe(writesAfterFirst.companion);
    expect(db._writes.pipelines).toBe(writesAfterFirst.pipelines);
    expect(db._writes.stages).toBe(writesAfterFirst.stages);
    expect(db._writes.receipts).toBe(writesAfterFirst.receipts + 1);
  });

  it("parents stages on the real pipeline id when that id is not the synthesized crmpl_ form (Defect 1)", async () => {
    const orgId = "org-existing";
    const realPipelineId = "already-there-not-synthesized";
    expect(realPipelineId).not.toBe(defaultSponsorPipelineId(orgId));

    const db = makeFakeDb({
      organizations: [{ id: orgId }],
      pipelines: [
        {
          id: realPipelineId,
          organizationId: orgId,
          key: "sponsor_deal",
          name: "Sponsor deal",
          subjectKindKey: "event_sponsor",
        },
      ],
    });

    const result = await ensureSponsorDealPipeline(db, orgId);

    expect(result.pipelineId).toBe(realPipelineId);
    expect(result.pipelineId).not.toBe(defaultSponsorPipelineId(orgId));
    expect(result.createdPipeline).toBe(false);
    expect(result.createdStageKeys).toEqual([...CRM_PIPELINE_STAGE_KEYS]);
    expect(db._stages).toHaveLength(7);
    expect(db._stages.every((row) => row.pipelineId === realPipelineId)).toBe(
      true,
    );
    expect(
      db._stages.some(
        (row) => row.pipelineId === defaultSponsorPipelineId(orgId),
      ),
    ).toBe(false);
    expect(db._pipelines).toHaveLength(1);
    expect(db._pipelines[0].id).toBe(realPipelineId);
  });

  it("summarizePipelineSeed counts a missing pipeline as seven missing stages", () => {
    expect(
      summarizePipelineSeed([
        { id: "a", pipelineId: null, stageKeys: [] },
        {
          id: "b",
          pipelineId: "p1",
          stageKeys: ["lead", "prospect"],
        },
      ]),
    ).toEqual({
      organizations: 2,
      missingPipelines: 1,
      missingStages: 12,
    });
  });
});
