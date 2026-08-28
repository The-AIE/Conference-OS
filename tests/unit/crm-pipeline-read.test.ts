/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  pipelineFindUnique: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  tagAssignmentFindMany: vi.fn(),
  taskGroupBy: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    organization: {
      findFirst: (...args: unknown[]) => mocks.organizationFindFirst(...args),
    },
    crmPipeline: {
      findUnique: (...args: unknown[]) => mocks.pipelineFindUnique(...args),
    },
    eventSponsor: {
      findMany: (...args: unknown[]) => mocks.eventSponsorFindMany(...args),
    },
    crmTagAssignment: {
      findMany: (...args: unknown[]) => mocks.tagAssignmentFindMany(...args),
    },
    crmTask: {
      groupBy: (...args: unknown[]) => mocks.taskGroupBy(...args),
    },
  },
}));

vi.mock("@/lib/crm/ensure-sponsor-pipeline", () => ({
  ensureSponsorDealPipeline: vi.fn(),
}));

import {
  listCrmOrgs as listCrmOrgsCompat,
  listCrmPipelineDeals as listCrmPipelineDealsCompat,
} from "../../src/lib/crm/local";
import {
  listCrmOrgs,
  listCrmPipelineDeals,
} from "../../src/lib/crm/pipeline-read";

const configuredStages = [
  {
    id: "stage-proposal",
    key: "proposal",
    name: "Proposal",
    position: 0,
    legacyStage: "PROPOSAL",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organizationFindFirst.mockResolvedValue({ id: "org-1" });
  mocks.pipelineFindUnique.mockResolvedValue({
    id: "pipeline-1",
    organizationId: "org-1",
    key: "sponsor_deal",
    stages: configuredStages,
  });
  mocks.eventSponsorFindMany.mockResolvedValue([]);
  mocks.tagAssignmentFindMany.mockResolvedValue([]);
  mocks.taskGroupBy.mockResolvedValue([]);
});

describe("CRM sponsor-pipeline read boundary", () => {
  it("keeps legacy exports as the same focused function references", () => {
    expect(listCrmOrgsCompat).toBe(listCrmOrgs);
    expect(listCrmPipelineDealsCompat).toBe(listCrmPipelineDeals);
  });

  it("skips enrichment queries for empty deal lists while preserving board stages", async () => {
    await expect(listCrmOrgs("event-1", "summit")).resolves.toEqual([]);
    await expect(
      listCrmPipelineDeals("event-1", "summit"),
    ).resolves.toEqual({ stages: configuredStages, deals: [] });

    expect(mocks.eventSponsorFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.tagAssignmentFindMany).not.toHaveBeenCalled();
    expect(mocks.taskGroupBy).not.toHaveBeenCalled();
  });

  it("preserves the event-scoped organization query, enrichment, and search contract", async () => {
    const closeAt = new Date("2026-09-10T15:30:00.000Z");
    mocks.eventSponsorFindMany.mockResolvedValue([
      {
        id: "deal-1",
        paid: false,
        pipelineStage: "PROPOSAL",
        pipelineStageId: null,
        pipelineStageDef: null,
        pipelineAmountCents: 125_000,
        expectedCloseAt: closeAt,
        sponsor: {
          companyName: "Acme Intelligence",
          contactName: "Legacy Contact",
          contactEmail: "legacy@example.test",
          contacts: [
            {
              name: "Priya Primary",
              email: "priya@example.test",
              isPrimary: true,
            },
          ],
        },
        tier: { name: "Platinum" },
      },
    ]);
    mocks.tagAssignmentFindMany.mockResolvedValue([
      { subjectId: "deal-1", tag: { name: "AI Partner" } },
    ]);
    mocks.taskGroupBy.mockResolvedValue([
      { subjectId: "deal-1", _count: { _all: 3 } },
    ]);

    const rows = await listCrmOrgs("event-1", "summit");

    expect(mocks.eventSponsorFindMany).toHaveBeenCalledWith({
      where: { eventId: "event-1" },
      select: {
        id: true,
        paid: true,
        pipelineStage: true,
        pipelineStageId: true,
        pipelineStageDef: {
          select: { id: true, key: true, pipelineId: true },
        },
        pipelineAmountCents: true,
        expectedCloseAt: true,
        sponsor: {
          select: {
            companyName: true,
            contactName: true,
            contactEmail: true,
            contacts: {
              where: { isPrimary: true },
              take: 1,
              orderBy: { createdAt: "asc" },
              select: { name: true, email: true, isPrimary: true },
            },
          },
        },
        tier: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    expect(mocks.tagAssignmentFindMany).toHaveBeenCalledWith({
      where: {
        eventId: "event-1",
        subjectKind: "EVENT_SPONSOR",
        subjectId: { in: ["deal-1"] },
      },
      select: {
        subjectId: true,
        tag: { select: { name: true } },
      },
    });
    expect(mocks.taskGroupBy).toHaveBeenCalledWith({
      by: ["subjectId"],
      where: {
        eventId: "event-1",
        subjectKind: "EVENT_SPONSOR",
        subjectId: { in: ["deal-1"] },
        completedAt: null,
      },
      _count: { _all: true },
    });
    expect(rows).toEqual([
      {
        kind: "EVENT_SPONSOR",
        id: "deal-1",
        name: "Acme Intelligence",
        contactName: "Priya Primary",
        contactEmail: "priya@example.test",
        tierName: "Platinum",
        stage: "PROPOSAL",
        paid: false,
        amountCents: 125_000,
        expectedCloseAt: "2026-09-10T15:30:00.000Z",
        tags: ["AI Partner"],
        openTaskCount: 3,
        href: "/organizer/events/summit/crm/people/EVENT_SPONSOR/deal-1",
      },
    ]);

    for (const q of [
      " acme ",
      "PRIYA",
      "priya@example.test",
      "platinum",
      "proposal",
      "partner",
    ]) {
      await expect(listCrmOrgs("event-1", "summit", { q })).resolves.toHaveLength(
        1,
      );
    }
    await expect(
      listCrmOrgs("event-1", "summit", { q: "not-present" }),
    ).resolves.toEqual([]);
  });
});
