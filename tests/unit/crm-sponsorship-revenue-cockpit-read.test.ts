/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readWorkspace: vi.fn(),
  revenueTargetFindUnique: vi.fn(),
  sponsorTierFindMany: vi.fn(),
  sponsorAddOnFindMany: vi.fn(),
  sponsorInventoryCommitmentFindMany: vi.fn(),
  eventSponsorFindMany: vi.fn(),
  eventSponsorAddOnFindMany: vi.fn(),
}));

vi.mock("@/lib/crm/sponsorship-workspace-read", () => ({
  readSponsorshipWorkspace: (...args: unknown[]) =>
    mocks.readWorkspace(...args),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    revenueTarget: {
      findUnique: (...args: unknown[]) =>
        mocks.revenueTargetFindUnique(...args),
    },
    sponsorTier: {
      findMany: (...args: unknown[]) => mocks.sponsorTierFindMany(...args),
    },
    sponsorAddOn: {
      findMany: (...args: unknown[]) => mocks.sponsorAddOnFindMany(...args),
    },
    sponsorInventoryCommitment: {
      findMany: (...args: unknown[]) =>
        mocks.sponsorInventoryCommitmentFindMany(...args),
    },
    eventSponsor: {
      findMany: (...args: unknown[]) => mocks.eventSponsorFindMany(...args),
    },
    eventSponsorAddOn: {
      findMany: (...args: unknown[]) =>
        mocks.eventSponsorAddOnFindMany(...args),
    },
  },
}));

import {
  SPONSORSHIP_REVENUE_COCKPIT_MAX_DB_OPERATIONS,
  readSponsorshipRevenueCockpit,
} from "../../src/lib/crm/sponsorship-revenue-cockpit-read";
import type { SponsorshipWorkspaceDto } from "../../src/lib/crm/sponsorship-workspace-read";

function workspace(): SponsorshipWorkspaceDto {
  return {
    event: {
      id: "event-authorized",
      slug: "summit",
      name: "Summit",
      mode: "admin",
      readOnly: false,
    },
    portfolio: {
      rows: [],
      hasMore: false,
      nextPortfolioCursor: null,
      cursor: null,
      pageSize: 50,
    },
    supportCandidates: {
      status: "available",
      value: {
        unlinked: [],
        hasMore: false,
        nextUnqualifiedCursor: null,
        cursor: null,
        unqualifiedPageSize: 25,
      },
    },
    supportCandidateScan: {
      status: "available",
      value: { truncated: false, nextCandidateCursor: null, scanned: 0 },
    },
    providerErrors: [],
    observedDbOperations: 6,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readWorkspace.mockResolvedValue(workspace());
  mocks.sponsorTierFindMany.mockResolvedValue([
    { id: "tier-level", name: "Gold", price: 10_000, maxSponsors: 3 },
  ]);
  mocks.sponsorAddOnFindMany.mockResolvedValue([
    { id: "addon-1", name: "Lanyard", price: 5_000, inventory: 2 },
  ]);
  mocks.sponsorInventoryCommitmentFindMany.mockResolvedValue([
    { itemKind: "TIER", itemId: "tier-level", committed: 1 },
    { itemKind: "ADDON", itemId: "addon-1", committed: 1 },
  ]);
  mocks.eventSponsorFindMany.mockImplementation(
    async (query: { where: { paid: boolean } }) =>
      query.where.paid
        ? [
            { tier: { price: 10_000, kind: "LEVEL" } },
            { tier: { price: 90_000, kind: "MEDIA" } },
          ]
        : [{ pipelineAmountCents: 50_000 }],
  );
  mocks.eventSponsorAddOnFindMany.mockResolvedValue([
    { addOn: { price: 2_000 } },
  ]);
  mocks.revenueTargetFindUnique.mockResolvedValue({ targetCents: 80_000 });
});

function expectExistingRevenueQueries(): void {
  expect(mocks.sponsorTierFindMany).toHaveBeenCalledWith({
    where: { eventId: "event-authorized", kind: "LEVEL" },
    orderBy: { displayOrder: "asc" },
    select: { id: true, name: true, price: true, maxSponsors: true },
  });
  expect(mocks.sponsorAddOnFindMany).toHaveBeenCalledWith({
    where: { eventId: "event-authorized", isActive: true },
    orderBy: { displayOrder: "asc" },
    select: { id: true, name: true, price: true, inventory: true },
  });
  expect(mocks.sponsorInventoryCommitmentFindMany).toHaveBeenCalledWith({
    where: { eventId: "event-authorized" },
    select: { itemKind: true, itemId: true, committed: true },
  });
  expect(mocks.eventSponsorFindMany).toHaveBeenCalledWith({
    where: { eventId: "event-authorized", paid: true },
    select: { tier: { select: { price: true, kind: true } } },
  });
  expect(mocks.eventSponsorAddOnFindMany).toHaveBeenCalledWith({
    where: { paid: true, eventSponsor: { eventId: "event-authorized" } },
    select: { addOn: { select: { price: true } } },
  });
  expect(mocks.eventSponsorFindMany).toHaveBeenCalledWith({
    where: {
      eventId: "event-authorized",
      paid: false,
      pipelineAmountCents: { not: null, gt: 0 },
      OR: [
        { pipelineStage: null },
        {
          pipelineStage: {
            in: ["LEAD", "PROSPECT", "QUALIFIED", "PROPOSAL", "COMMITTED"],
          },
        },
      ],
    },
    select: { pipelineAmountCents: true },
  });
}

describe("CRM sponsorship revenue cockpit read model", () => {
  it("uses the authorized workspace event, existing revenue stream, and one event-level target lookup", async () => {
    const input = { pageSize: 75, portfolioCursor: "cursor-1" };
    const result = await readSponsorshipRevenueCockpit("summit", input);

    expect(mocks.readWorkspace).toHaveBeenCalledWith("summit", input);
    expectExistingRevenueQueries();
    expect(mocks.sponsorTierFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.sponsorAddOnFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.sponsorInventoryCommitmentFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.eventSponsorFindMany).toHaveBeenCalledTimes(2);
    expect(mocks.eventSponsorAddOnFindMany).toHaveBeenCalledTimes(1);
    expect(mocks.revenueTargetFindUnique).toHaveBeenCalledTimes(1);
    expect(mocks.revenueTargetFindUnique).toHaveBeenCalledWith({
      where: {
        eventId_streamKey: {
          eventId: "event-authorized",
          streamKey: "sponsorship",
        },
      },
      select: { targetCents: true },
    });
    expect(result?.revenue).toEqual({
      status: "available",
      value: {
        actualCents: 12_000,
        planCents: 50_000,
        pctToPlan: 0.24,
      },
    });
    expect(result?.target).toEqual({
      status: "available",
      value: {
        targetCents: 80_000,
        gapCents: 68_000,
        pctToTarget: 0.15,
      },
    });
    expect(result?.observedDbOperations).toBe(
      SPONSORSHIP_REVENUE_COCKPIT_MAX_DB_OPERATIONS,
    );
  });

  it("preserves missing, stored-zero, and above-target semantics without inventing a per-deal goal", async () => {
    mocks.revenueTargetFindUnique.mockResolvedValueOnce(null);
    const missing = await readSponsorshipRevenueCockpit("summit");
    expect(missing?.target).toEqual({
      status: "available",
      value: { targetCents: null, gapCents: null, pctToTarget: null },
    });

    mocks.revenueTargetFindUnique.mockResolvedValueOnce({ targetCents: 0 });
    const zero = await readSponsorshipRevenueCockpit("summit");
    expect(zero?.target).toEqual({
      status: "available",
      value: { targetCents: 0, gapCents: -12_000, pctToTarget: null },
    });

    mocks.revenueTargetFindUnique.mockResolvedValueOnce({
      targetCents: 10_000,
    });
    const ahead = await readSponsorshipRevenueCockpit("summit");
    expect(ahead?.target).toEqual({
      status: "available",
      value: { targetCents: 10_000, gapCents: -2_000, pctToTarget: 1.2 },
    });
  });

  it("keeps successful provider data when target or revenue is unavailable", async () => {
    mocks.revenueTargetFindUnique.mockRejectedValueOnce(new Error("target"));
    const targetFailure = await readSponsorshipRevenueCockpit("summit");
    expect(targetFailure?.revenue.status).toBe("available");
    expect(targetFailure?.target).toEqual({ status: "unavailable" });
    expect(targetFailure?.providerErrors).toEqual([
      {
        provider: "target",
        code: "PROVIDER_UNAVAILABLE",
        message: "target data is temporarily unavailable",
      },
    ]);

    mocks.sponsorTierFindMany.mockRejectedValueOnce(new Error("revenue"));
    const revenueFailure = await readSponsorshipRevenueCockpit("summit");
    expect(revenueFailure?.revenue).toEqual({ status: "unavailable" });
    expect(revenueFailure?.target).toEqual({
      status: "available",
      value: { targetCents: 80_000, gapCents: null, pctToTarget: null },
    });
    expect(revenueFailure?.providerErrors).toEqual([
      {
        provider: "revenue",
        code: "PROVIDER_UNAVAILABLE",
        message: "revenue data is temporarily unavailable",
      },
    ]);
  });

  it("does not query money providers when the authorized workspace is missing", async () => {
    mocks.readWorkspace.mockResolvedValueOnce(null);

    await expect(
      readSponsorshipRevenueCockpit("missing-event"),
    ).resolves.toBeNull();
    expect(mocks.sponsorTierFindMany).not.toHaveBeenCalled();
    expect(mocks.sponsorAddOnFindMany).not.toHaveBeenCalled();
    expect(mocks.sponsorInventoryCommitmentFindMany).not.toHaveBeenCalled();
    expect(mocks.eventSponsorFindMany).not.toHaveBeenCalled();
    expect(mocks.eventSponsorAddOnFindMany).not.toHaveBeenCalled();
    expect(mocks.revenueTargetFindUnique).not.toHaveBeenCalled();
  });
});
