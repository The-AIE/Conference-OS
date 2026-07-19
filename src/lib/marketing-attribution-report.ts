/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import {
  REPORT_EXPORT_LIMIT,
  type ReportRow,
} from "@/lib/reports/types";

interface AttributionAggregate {
  source: string;
  medium: string;
  campaign: string;
  registrations: bigint;
  revenueCents: bigint;
}

export interface AttributionReportResult {
  rows: ReportRow[];
  truncated: boolean;
}

const QUERY_LIMIT = REPORT_EXPORT_LIMIT + 1;

const money = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);

function dateParts(value: string): [number, number, number] {
  const [year, month, day] = value.split("-").map(Number);
  return [year, month, day];
}

function nextDate(value: string): string {
  const [year, month, day] = dateParts(value);
  return new Date(Date.UTC(year, month - 1, day + 1))
    .toISOString()
    .slice(0, 10);
}

function localDateAt(
  instant: number,
  formatter: Intl.DateTimeFormat,
): string {
  const parts = formatter.formatToParts(new Date(instant));
  const value = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
  return `${value.year}-${value.month}-${value.day}`;
}

/** Find the first real instant belonging to an event-local calendar date. */
export function eventDateBoundary(value: string, timeZone: string): Date {
  const [year, month, day] = dateParts(value);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const guess = Date.UTC(year, month - 1, day);
  let low = guess - 48 * 60 * 60 * 1000;
  let high = guess + 48 * 60 * 60 * 1000;

  // Local dates are monotonic in this narrow window. Binary search finds the
  // first instant at or after the requested date, including a 01:00 boundary
  // when a midnight DST jump makes 00:00 nonexistent.
  while (low < high) {
    const midpoint = Math.floor((low + high) / 2);
    if (localDateAt(midpoint, formatter) < value) low = midpoint + 1;
    else high = midpoint;
  }

  if (localDateAt(low, formatter) !== value) {
    throw new RangeError(`Calendar date ${value} does not exist in ${timeZone}`);
  }
  return new Date(low);
}

export function attributionRegistrationRange(
  filters: Record<string, string>,
  timeZone: string,
) {
  return {
    from: filters.from ? eventDateBoundary(filters.from, timeZone) : null,
    through: filters.to
      ? eventDateBoundary(nextDate(filters.to), timeZone)
      : null,
  };
}

export async function runMarketingAttributionReportWithClient(
  client: PrismaClient,
  {
    eventId,
    timezone,
    filters,
  }: {
    eventId: string;
    timezone: string;
    filters: Record<string, string>;
  },
): Promise<AttributionReportResult> {
  const lastTouch = filters.touch === "Last touch";
  const touchLabel = lastTouch ? "Last touch" : "First touch";
  const source = lastTouch
    ? Prisma.sql`r."lastTouchUtmSource"`
    : Prisma.sql`r."firstTouchUtmSource"`;
  const medium = lastTouch
    ? Prisma.sql`r."lastTouchUtmMedium"`
    : Prisma.sql`r."firstTouchUtmMedium"`;
  const campaign = lastTouch
    ? Prisma.sql`r."lastTouchUtmCampaign"`
    : Prisma.sql`r."firstTouchUtmCampaign"`;
  const range = attributionRegistrationRange(filters, timezone);
  const fromSql = range.from
    ? Prisma.sql`AND r."createdAt" >= ${range.from}`
    : Prisma.empty;
  const throughSql = range.through
    ? Prisma.sql`AND r."createdAt" < ${range.through}`
    : Prisma.empty;

  const aggregates = await client.$queryRaw<AttributionAggregate[]>(Prisma.sql`
    SELECT
      COALESCE(NULLIF(${source}, ''), '(direct)') AS "source",
      COALESCE(NULLIF(${medium}, ''), '(none)') AS "medium",
      COALESCE(NULLIF(${campaign}, ''), '(none)') AS "campaign",
      COUNT(*)::bigint AS "registrations",
      SUM((
        CASE
          WHEN r."isScholarship" = true THEN 0
          WHEN gs."id" IS NOT NULL AND go."paymentStatus" = 'PAID' THEN go."unitPriceCents"
          WHEN r."ticketOrderId" IS NOT NULL AND o."paymentStatus" = 'PAID' THEN o."amountCents"
          WHEN r."stripePaymentId" IS NOT NULL THEN COALESCE(r."paidAmountCents", 0)
          ELSE 0
        END
      )::bigint)::bigint AS "revenueCents"
    FROM "Registration" r
    LEFT JOIN "TicketOrder" o ON o."id" = r."ticketOrderId"
    LEFT JOIN "GroupSeat" gs ON gs."registrationId" = r."id"
    LEFT JOIN "GroupOrder" go ON go."id" = gs."groupOrderId"
    WHERE r."eventId" = ${eventId}
      AND r."status" IN ('GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN')
      ${fromSql}
      ${throughSql}
    GROUP BY
      COALESCE(NULLIF(${source}, ''), '(direct)'),
      COALESCE(NULLIF(${medium}, ''), '(none)'),
      COALESCE(NULLIF(${campaign}, ''), '(none)')
    ORDER BY "revenueCents" DESC, "registrations" DESC, "source", "medium", "campaign"
    LIMIT ${QUERY_LIMIT}
  `);

  const rows = aggregates.slice(0, REPORT_EXPORT_LIMIT).map((aggregate) => {
    const registrations = Number(aggregate.registrations);
    const revenueCents = Number(aggregate.revenueCents);
    return {
      __rowId: `${touchLabel}:${aggregate.source}:${aggregate.medium}:${aggregate.campaign}`,
      __revenueCents: revenueCents,
      touch: touchLabel,
      source: aggregate.source,
      medium: aggregate.medium,
      campaign: aggregate.campaign,
      registrations,
      revenue: money(revenueCents),
      averageRevenue: money(
        registrations > 0 ? Math.round(revenueCents / registrations) : 0,
      ),
    };
  });

  return {
    rows,
    truncated: aggregates.length > REPORT_EXPORT_LIMIT,
  };
}
