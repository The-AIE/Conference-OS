/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { prisma } from "@/lib/db";
import {
  buildRevenueDashboard,
  SPONSORSHIP_STREAM_KEY,
} from "@/lib/revenue-dashboard-core";
import { getSponsorshipRevenue } from "@/lib/services/expenses";
import {
  readSponsorshipWorkspace,
  type ProviderValue,
  type SponsorPortfolioInput,
  type SponsorshipWorkspaceDto,
} from "@/lib/crm/sponsorship-workspace-read";

const SPONSORSHIP_REVENUE_STREAM_DB_OPERATIONS = 6;
export const SPONSORSHIP_REVENUE_COCKPIT_MAX_DB_OPERATIONS = 7;

export type SponsorshipRevenueCockpitProvider = "revenue" | "target";

export type SponsorshipRevenueCockpitProviderError = {
  provider: SponsorshipRevenueCockpitProvider;
  code: "PROVIDER_UNAVAILABLE";
  message: string;
};

export type SponsorshipRevenueCockpitDto = {
  workspace: SponsorshipWorkspaceDto;
  revenue: ProviderValue<{
    actualCents: number;
    planCents: number;
    pctToPlan: number | null;
  }>;
  target: ProviderValue<{
    targetCents: number | null;
    gapCents: number | null;
    pctToTarget: number | null;
  }>;
  providerErrors: SponsorshipRevenueCockpitProviderError[];
  observedDbOperations: number;
};

type SponsorshipRevenueSource = Awaited<
  ReturnType<typeof getSponsorshipRevenue>
>;

export type SponsorshipRevenueCockpitReadDependencies = {
  readWorkspace(
    eventSlug: string,
    input?: SponsorPortfolioInput,
  ): Promise<SponsorshipWorkspaceDto | null>;
  getRevenue(eventId: string): Promise<SponsorshipRevenueSource>;
  findTarget(eventId: string): Promise<{ targetCents: number } | null>;
};

function providerError(
  provider: SponsorshipRevenueCockpitProvider,
): SponsorshipRevenueCockpitProviderError {
  return {
    provider,
    code: "PROVIDER_UNAVAILABLE",
    message: `${provider} data is temporarily unavailable`,
  };
}

function sponsorshipSeries(
  revenue: SponsorshipRevenueSource,
  targetCents: number | null,
) {
  const dashboard = buildRevenueDashboard({
    sponsorship: { ...revenue, targetCents },
    tickets: { planCents: 0, actualCents: 0, targetCents: null },
    ticketTypes: [],
    expenses: { budgetedCents: 0, actualCents: 0 },
  });
  const stream = dashboard.streams.find(
    (candidate) => candidate.key === SPONSORSHIP_STREAM_KEY,
  );
  if (!stream) {
    throw new Error("Sponsorship revenue stream is unavailable");
  }
  return stream;
}

export function createSponsorshipRevenueCockpitReader(
  deps: SponsorshipRevenueCockpitReadDependencies,
) {
  return async function readSponsorshipRevenueCockpit(
    eventSlug: string,
    input: SponsorPortfolioInput = {},
  ): Promise<SponsorshipRevenueCockpitDto | null> {
    // The shared workspace reader owns authorization and event-slug isolation.
    // Revenue providers receive only the event id returned by that boundary.
    const workspace = await deps.readWorkspace(eventSlug, input);
    if (!workspace) return null;

    let observedDbOperations = 0;
    const dbOperation = async <T>(
      weight: number,
      operation: () => Promise<T>,
    ): Promise<T> => {
      observedDbOperations += weight;
      if (
        observedDbOperations > SPONSORSHIP_REVENUE_COCKPIT_MAX_DB_OPERATIONS
      ) {
        throw new Error(
          "Sponsorship revenue cockpit database operation ceiling exceeded",
        );
      }
      return operation();
    };

    const [revenueResult, targetResult] = await Promise.allSettled([
      dbOperation(SPONSORSHIP_REVENUE_STREAM_DB_OPERATIONS, () =>
        deps.getRevenue(workspace.event.id),
      ),
      dbOperation(1, () => deps.findTarget(workspace.event.id)),
    ]);

    const errors: SponsorshipRevenueCockpitProviderError[] = [];
    if (revenueResult.status === "rejected") {
      errors.push(providerError("revenue"));
    }
    if (targetResult.status === "rejected") {
      errors.push(providerError("target"));
    }

    const targetCents =
      targetResult.status === "fulfilled"
        ? (targetResult.value?.targetCents ?? null)
        : null;

    if (revenueResult.status === "rejected") {
      return {
        workspace,
        revenue: { status: "unavailable" },
        target:
          targetResult.status === "fulfilled"
            ? {
                status: "available",
                value: {
                  targetCents,
                  gapCents: null,
                  pctToTarget: null,
                },
              }
            : { status: "unavailable" },
        providerErrors: errors,
        observedDbOperations,
      };
    }

    const stream = sponsorshipSeries(revenueResult.value, targetCents);
    return {
      workspace,
      revenue: {
        status: "available",
        value: {
          actualCents: stream.actualCents,
          planCents: stream.planCents,
          pctToPlan: stream.pctToPlan,
        },
      },
      target:
        targetResult.status === "fulfilled"
          ? {
              status: "available",
              value: {
                targetCents,
                gapCents:
                  targetCents == null ? null : targetCents - stream.actualCents,
                pctToTarget: stream.pctToTarget,
              },
            }
          : { status: "unavailable" },
      providerErrors: errors,
      observedDbOperations,
    };
  };
}

const defaultDependencies: SponsorshipRevenueCockpitReadDependencies = {
  readWorkspace: readSponsorshipWorkspace,
  getRevenue: getSponsorshipRevenue,
  findTarget(eventId) {
    return prisma.revenueTarget.findUnique({
      where: {
        eventId_streamKey: {
          eventId,
          streamKey: SPONSORSHIP_STREAM_KEY,
        },
      },
      select: { targetCents: true },
    });
  },
};

export const readSponsorshipRevenueCockpit =
  createSponsorshipRevenueCockpitReader(defaultDependencies);
