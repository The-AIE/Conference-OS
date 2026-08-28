/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  persistSponsorPipelineStage: vi.fn(),
  isSponsorPipelineUserError: vi.fn(),
  recordCrmActivity: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/crm/activity", () => ({
  recordCrmActivity: (...args: unknown[]) => mocks.recordCrmActivity(...args),
}));

vi.mock("@/lib/crm/sponsor-pipeline", () => ({
  isSponsorPipelineUserError: (...args: unknown[]) =>
    mocks.isSponsorPipelineUserError(...args),
  persistSponsorPipelineStage: (...args: unknown[]) =>
    mocks.persistSponsorPipelineStage(...args),
  loadSponsorPipeline: vi.fn(),
  resolveSponsorDealStageKey: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  createLogger: () => ({
    error: (...args: unknown[]) => mocks.logError(...args),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { setCrmPipelineStage } from "@/lib/crm/pipeline-command";
import { setCrmPipelineStage as legacySetCrmPipelineStage } from "@/lib/crm/local";

const persisted = (overrides?: Record<string, unknown>) => ({
  eventSponsorId: "deal-1",
  stage: "nurture",
  stageDefinitionId: "stage-nurture",
  paid: false,
  previousStage: "proposal",
  amountCents: 125_000,
  expectedCloseAt: new Date("2026-09-15T13:00:00.000Z"),
  ...overrides,
});

describe("setCrmPipelineStage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSponsorPipelineUserError.mockReturnValue(false);
  });

  it("keeps the crm/local compatibility export wired to the focused command", () => {
    expect(legacySetCrmPipelineStage).toBe(setCrmPipelineStage);
  });

  it.each([-1, Number.POSITIVE_INFINITY])(
    "rejects invalid amount %s before persistence",
    async (amountCents) => {
      await expect(
        setCrmPipelineStage({
          eventId: "event-1",
          eventSponsorId: "deal-1",
          stage: "nurture",
          amountCents,
        }),
      ).resolves.toEqual({ ok: false, error: "Invalid pipeline amount" });

      expect(mocks.persistSponsorPipelineStage).not.toHaveBeenCalled();
      expect(mocks.recordCrmActivity).not.toHaveBeenCalled();
    },
  );

  it("rejects an invalid expected-close date before persistence", async () => {
    await expect(
      setCrmPipelineStage({
        eventId: "event-1",
        eventSponsorId: "deal-1",
        stage: "nurture",
        expectedCloseAtIso: "not-a-date",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Invalid expected close date",
    });

    expect(mocks.persistSponsorPipelineStage).not.toHaveBeenCalled();
    expect(mocks.recordCrmActivity).not.toHaveBeenCalled();
  });

  it("defaults to dry-run, normalizes inputs, and returns the same preview shape", async () => {
    mocks.persistSponsorPipelineStage.mockResolvedValue(persisted());

    await expect(
      setCrmPipelineStage({
        eventId: "event-1",
        eventSponsorId: "deal-1",
        stage: "nurture",
        amountCents: 125_000.9,
        expectedCloseAtIso: "2026-09-15T13:00:00.000Z",
        actorClerkId: "admin-1",
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: true,
      preview: {
        eventSponsorId: "deal-1",
        stage: "nurture",
        stageDefinitionId: "stage-nurture",
        paid: false,
        previousStage: "proposal",
        amountCents: 125_000,
        expectedCloseAt: "2026-09-15T13:00:00.000Z",
      },
    });

    expect(mocks.persistSponsorPipelineStage).toHaveBeenCalledTimes(1);
    expect(mocks.persistSponsorPipelineStage).toHaveBeenCalledWith({
      eventId: "event-1",
      eventSponsorId: "deal-1",
      stage: "nurture",
      amountCents: 125_000,
      expectedCloseAt: new Date("2026-09-15T13:00:00.000Z"),
      dryRun: true,
    });
    expect(mocks.recordCrmActivity).not.toHaveBeenCalled();
  });

  it("records the preserved activity after an applied mutation", async () => {
    mocks.persistSponsorPipelineStage.mockResolvedValue(
      persisted({ amountCents: null, expectedCloseAt: null, paid: true }),
    );
    mocks.recordCrmActivity.mockResolvedValue({ id: "activity-1" });

    await expect(
      setCrmPipelineStage({
        eventId: "event-1",
        eventSponsorId: "deal-1",
        stage: "paid",
        amountCents: null,
        expectedCloseAtIso: null,
        dryRun: false,
      }),
    ).resolves.toEqual({
      ok: true,
      dryRun: false,
      applied: {
        eventSponsorId: "deal-1",
        stage: "nurture",
        stageDefinitionId: "stage-nurture",
        paid: true,
        previousStage: "proposal",
        amountCents: null,
        expectedCloseAt: null,
      },
    });

    expect(mocks.persistSponsorPipelineStage).toHaveBeenCalledTimes(1);
    expect(mocks.persistSponsorPipelineStage).toHaveBeenCalledWith({
      eventId: "event-1",
      eventSponsorId: "deal-1",
      stage: "paid",
      amountCents: null,
      expectedCloseAt: null,
      dryRun: false,
    });
    expect(mocks.recordCrmActivity).toHaveBeenCalledTimes(1);
    expect(mocks.recordCrmActivity).toHaveBeenCalledWith({
      eventId: "event-1",
      subjectKind: "EVENT_SPONSOR",
      subjectId: "deal-1",
      kind: "stage_changed",
      summary: "Pipeline stage → nurture",
      actorClerkId: null,
      payload: { stage: "nurture", paid: true },
    });
  });

  it("preserves known service errors without logging internals", async () => {
    mocks.persistSponsorPipelineStage.mockRejectedValue(
      new Error("Sponsor deal not found"),
    );
    mocks.isSponsorPipelineUserError.mockReturnValue(true);

    await expect(
      setCrmPipelineStage({
        eventId: "event-1",
        eventSponsorId: "missing-deal",
        stage: "nurture",
      }),
    ).resolves.toEqual({ ok: false, error: "Sponsor deal not found" });

    expect(mocks.logError).not.toHaveBeenCalled();
    expect(mocks.recordCrmActivity).not.toHaveBeenCalled();
  });

  it("maps unexpected failures to the stable error and logs scoped identifiers", async () => {
    const failure = new Error("database details");
    mocks.persistSponsorPipelineStage.mockRejectedValue(failure);

    await expect(
      setCrmPipelineStage({
        eventId: "event-1",
        eventSponsorId: "deal-1",
        stage: "nurture",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Failed to update pipeline stage",
    });

    expect(mocks.logError).toHaveBeenCalledWith(
      "setCrmPipelineStage failed",
      failure,
      { eventId: "event-1", eventSponsorId: "deal-1" },
    );
    expect(mocks.recordCrmActivity).not.toHaveBeenCalled();
  });
});
