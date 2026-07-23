/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

import { Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  attributionRegistrationRange,
} from '@/lib/marketing-attribution-report';
import {
  aggregateRoiByChannel,
  joinSpendAndRegistrations,
  type AttributionTouchModel,
  type ChannelRoiRow,
  type RegistrationAttributionRow,
  type SpendSnapshot,
} from './attribution';
import { fetchAllChannelPerformance } from './spend';

interface RegistrationRevenueRow {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  revenueCents: bigint;
}

function touchColumns(touch: AttributionTouchModel) {
  if (touch === 'last') {
    return {
      source: Prisma.sql`r."lastTouchUtmSource"`,
      medium: Prisma.sql`r."lastTouchUtmMedium"`,
      campaign: Prisma.sql`r."lastTouchUtmCampaign"`,
    };
  }
  return {
    source: Prisma.sql`r."firstTouchUtmSource"`,
    medium: Prisma.sql`r."firstTouchUtmMedium"`,
    campaign: Prisma.sql`r."firstTouchUtmCampaign"`,
  };
}

export async function loadPaidRegistrationAttribution(
  client: PrismaClient,
  input: {
    eventId: string;
    timezone: string;
    filters?: Record<string, string>;
    touch?: AttributionTouchModel;
  },
): Promise<RegistrationAttributionRow[]> {
  const touch = input.touch ?? 'last';
  const cols = touchColumns(touch);
  const filters = input.filters ?? {};
  const range = attributionRegistrationRange(filters, input.timezone);
  const fromSql = range.from
    ? Prisma.sql`AND r."createdAt" >= ${range.from}`
    : Prisma.empty;
  const throughSql = range.through
    ? Prisma.sql`AND r."createdAt" < ${range.through}`
    : Prisma.empty;

  // One row per registration (not pre-aggregated) so join logic can filter
  // paid-only mediums/sources without a second SQL dialect branch.
  const rows = await client.$queryRaw<RegistrationRevenueRow[]>(Prisma.sql`
    SELECT
      ${cols.source} AS "source",
      ${cols.medium} AS "medium",
      ${cols.campaign} AS "campaign",
      (
        CASE
          WHEN r."isScholarship" = true THEN 0
          WHEN gs."id" IS NOT NULL AND go."paymentStatus" = 'PAID' THEN go."unitPriceCents"
          WHEN r."ticketOrderId" IS NOT NULL AND o."paymentStatus" = 'PAID' THEN o."amountCents"
          WHEN r."stripePaymentId" IS NOT NULL THEN COALESCE(r."paidAmountCents", 0)
          ELSE 0
        END
      )::bigint AS "revenueCents"
    FROM "Registration" r
    LEFT JOIN "TicketOrder" o ON o."id" = r."ticketOrderId"
    LEFT JOIN "GroupSeat" gs ON gs."registrationId" = r."id"
    LEFT JOIN "GroupOrder" go ON go."id" = gs."groupOrderId"
    WHERE r."eventId" = ${input.eventId}
      AND r."status" IN ('GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN')
      ${fromSql}
      ${throughSql}
  `);

  return rows.map((row) => ({
    source: row.source,
    medium: row.medium,
    campaign: row.campaign,
    revenueCents: Number(row.revenueCents),
  }));
}

export async function loadStoredSpendSnapshots(
  client: PrismaClient,
  input: {
    eventId: string;
    from?: Date | null;
    through?: Date | null;
  },
): Promise<SpendSnapshot[]> {
  const rows = await client.promoChannelPerformance.findMany({
    where: {
      eventId: input.eventId,
      ...(input.from || input.through
        ? {
            metricDate: {
              ...(input.from ? { gte: input.from } : {}),
              ...(input.through ? { lt: input.through } : {}),
            },
          }
        : {}),
    },
    select: {
      channel: true,
      utmSource: true,
      utmMedium: true,
      utmCampaign: true,
      externalCampaignId: true,
      spendCents: true,
      impressions: true,
      clicks: true,
      currency: true,
    },
  });

  return rows.map((row) => ({
    channel: row.channel,
    utmSource: row.utmSource,
    utmMedium: row.utmMedium,
    utmCampaign: row.utmCampaign,
    externalCampaignId: row.externalCampaignId || undefined,
    spendCents: row.spendCents,
    impressions: row.impressions,
    clicks: row.clicks,
    currency: row.currency,
  }));
}

/**
 * Upsert provider snapshots into PromoChannelPerformance for a single metric day.
 * Used by sync actions and tests; providers may pass multi-day rows by calling
 * once per day.
 */
export async function upsertSpendSnapshots(
  client: PrismaClient,
  input: {
    eventId: string;
    metricDate: Date;
    provider: string;
    snapshots: SpendSnapshot[];
  },
): Promise<number> {
  let written = 0;
  const metricDate = new Date(
    Date.UTC(
      input.metricDate.getUTCFullYear(),
      input.metricDate.getUTCMonth(),
      input.metricDate.getUTCDate(),
    ),
  );
  const now = new Date();

  for (const snap of input.snapshots) {
    const externalCampaignId = snap.externalCampaignId?.trim() || '';
    await client.promoChannelPerformance.upsert({
      where: {
        eventId_channel_metricDate_utmSource_utmMedium_utmCampaign_externalCampaignId:
          {
            eventId: input.eventId,
            channel: snap.channel,
            metricDate,
            utmSource: snap.utmSource,
            utmMedium: snap.utmMedium || 'paid',
            utmCampaign: snap.utmCampaign,
            externalCampaignId,
          },
      },
      create: {
        eventId: input.eventId,
        channel: snap.channel,
        metricDate,
        utmSource: snap.utmSource,
        utmMedium: snap.utmMedium || 'paid',
        utmCampaign: snap.utmCampaign,
        externalCampaignId,
        spendCents: Math.max(0, snap.spendCents | 0),
        impressions: Math.max(0, snap.impressions | 0),
        clicks: Math.max(0, snap.clicks | 0),
        currency: snap.currency || 'USD',
        provider: input.provider,
        lastSyncedAt: now,
      },
      update: {
        spendCents: Math.max(0, snap.spendCents | 0),
        impressions: Math.max(0, snap.impressions | 0),
        clicks: Math.max(0, snap.clicks | 0),
        currency: snap.currency || 'USD',
        provider: input.provider,
        lastSyncedAt: now,
      },
    });
    written += 1;
  }
  return written;
}

export interface PaidPromoRoiResult {
  rows: ChannelRoiRow[];
  byChannel: ChannelRoiRow[];
  touch: AttributionTouchModel;
  /** Human-readable notes when spend providers degraded. */
  notes: string[];
  totals: {
    spendCents: number;
    registrations: number;
    revenueCents: number;
    costPerRegistrationCents: number | null;
  };
}

export async function computePaidPromoRoiWithClient(
  client: PrismaClient,
  input: {
    eventId: string;
    timezone: string;
    filters?: Record<string, string>;
    touch?: AttributionTouchModel;
    /**
     * When true, also attempt live provider pulls and merge (does not persist).
     * Default false — use stored PromoChannelPerformance rows only.
     */
    includeLivePull?: boolean;
  },
): Promise<PaidPromoRoiResult> {
  const touch = input.touch ?? 'last';
  const filters = input.filters ?? {};
  const range = attributionRegistrationRange(filters, input.timezone);

  const [registrations, storedSpend] = await Promise.all([
    loadPaidRegistrationAttribution(client, {
      eventId: input.eventId,
      timezone: input.timezone,
      filters,
      touch,
    }),
    loadStoredSpendSnapshots(client, {
      eventId: input.eventId,
      from: range.from,
      through: range.through,
    }),
  ]);

  const notes: string[] = [];
  let spend = storedSpend;

  if (input.includeLivePull) {
    const live = await fetchAllChannelPerformance({
      eventId: input.eventId,
      range: {
        from: range.from ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        through: range.through ?? new Date(),
      },
    });
    if (live.snapshots.length > 0) {
      spend = [...storedSpend, ...live.snapshots];
    }
    for (const d of live.degradedProviders) {
      if (d.reason) notes.push(`${d.provider}: ${d.reason}`);
    }
  }

  if (spend.length === 0) {
    notes.push(
      'No spend data stored yet. Showing UTM-attributed paid registrations only; cost-per-registration appears when channel insights or manual spend is synced.',
    );
  }

  const rows = joinSpendAndRegistrations({
    spend,
    registrations,
    paidOnly: true,
  });
  const byChannel = aggregateRoiByChannel(rows);

  const totals = rows.reduce(
    (acc, row) => {
      acc.spendCents += row.spendCents;
      acc.registrations += row.registrations;
      acc.revenueCents += row.revenueCents;
      return acc;
    },
    { spendCents: 0, registrations: 0, revenueCents: 0 },
  );

  const costPerRegistrationCents =
    totals.spendCents > 0 && totals.registrations > 0
      ? Math.round(totals.spendCents / totals.registrations)
      : null;

  return {
    rows,
    byChannel,
    touch,
    notes,
    totals: { ...totals, costPerRegistrationCents },
  };
}

export async function computePaidPromoRoi(
  input: Parameters<typeof computePaidPromoRoiWithClient>[1],
): Promise<PaidPromoRoiResult> {
  return computePaidPromoRoiWithClient(prisma, input);
}
