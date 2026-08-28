/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { recordCrmActivity } from "@/lib/crm/activity";
import {
  isSponsorPipelineUserError,
  persistSponsorPipelineStage,
} from "@/lib/crm/sponsor-pipeline";
import { createLogger } from "@/lib/logger";

const log = createLogger("crm-local-people");

export interface SetCrmPipelineStageInput {
  eventId: string;
  eventSponsorId: string;
  stage: string;
  amountCents?: number | null;
  expectedCloseAtIso?: string | null;
  actorClerkId?: string | null;
  dryRun?: boolean;
}

export interface CrmPipelineStageResultData {
  eventSponsorId: string;
  stage: string;
  stageDefinitionId: string;
  paid: boolean;
  previousStage: string;
  amountCents?: number | null;
  expectedCloseAt?: string | null;
}

export type CrmPipelineStageResult =
  | {
      ok: true;
      dryRun: true;
      preview: CrmPipelineStageResultData;
      applied?: never;
    }
  | {
      ok: true;
      dryRun: false;
      applied: CrmPipelineStageResultData;
      preview?: never;
    }
  | { ok: false; error: string };

/** Set pipeline stage on an EVENT_SPONSOR deal. Dry-run is the default. */
export async function setCrmPipelineStage(
  input: SetCrmPipelineStageInput,
): Promise<CrmPipelineStageResult> {
  let amountCents: number | null | undefined = undefined;
  if (input.amountCents !== undefined) {
    if (
      input.amountCents != null &&
      (!Number.isFinite(input.amountCents) || input.amountCents < 0)
    ) {
      return { ok: false, error: "Invalid pipeline amount" };
    }
    amountCents =
      input.amountCents == null ? null : Math.floor(input.amountCents);
  }

  let expectedCloseAt: Date | null | undefined = undefined;
  if (input.expectedCloseAtIso !== undefined) {
    if (input.expectedCloseAtIso == null || input.expectedCloseAtIso === "") {
      expectedCloseAt = null;
    } else {
      const parsed = new Date(input.expectedCloseAtIso);
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false, error: "Invalid expected close date" };
      }
      expectedCloseAt = parsed;
    }
  }

  const dryRun = input.dryRun !== false;
  let mutation: Awaited<ReturnType<typeof persistSponsorPipelineStage>>;
  try {
    mutation = await persistSponsorPipelineStage({
      eventId: input.eventId,
      eventSponsorId: input.eventSponsorId,
      stage: input.stage,
      amountCents,
      expectedCloseAt,
      dryRun,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (isSponsorPipelineUserError(message)) {
      return { ok: false, error: message };
    }
    log.error("setCrmPipelineStage failed", error, {
      eventId: input.eventId,
      eventSponsorId: input.eventSponsorId,
    });
    return { ok: false, error: "Failed to update pipeline stage" };
  }

  const result: CrmPipelineStageResultData = {
    eventSponsorId: mutation.eventSponsorId,
    stage: mutation.stage,
    stageDefinitionId: mutation.stageDefinitionId,
    paid: mutation.paid,
    previousStage: mutation.previousStage,
    amountCents: mutation.amountCents,
    expectedCloseAt: mutation.expectedCloseAt?.toISOString() ?? null,
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: result,
    };
  }

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: "EVENT_SPONSOR",
    subjectId: mutation.eventSponsorId,
    kind: "stage_changed",
    summary: `Pipeline stage → ${mutation.stage}`,
    actorClerkId: input.actorClerkId ?? null,
    payload: { stage: mutation.stage, paid: mutation.paid },
  });

  return {
    ok: true,
    dryRun: false,
    applied: result,
  };
}
