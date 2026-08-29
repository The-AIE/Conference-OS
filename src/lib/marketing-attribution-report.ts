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
  campaignPages?: CampaignPageRollupRow[];
}

export interface CampaignPageRollupRow {
  pageId: string;
  slug: string;
  title: string;
  utmCampaignDefault: string | null;
  registrations: number;
  clickIdRegistrations: number;
}

export interface CampaignPageRollupPage {
  id: string;
  slug: string;
  title: string;
  utmCampaignDefault: string | null;
}

export interface CampaignPageRollupRegistration {
  id: string;
  createdAt?: Date;
  firstTouchUtmCampaign: string | null;
  lastTouchUtmCampaign: string | null;
  firstTouchClickIds: unknown;
  lastTouchClickIds: unknown;
  attributionVisitorId: string | null;
}

export interface CampaignPageRollupView {
  id?: string;
  visitorId: string | null;
  path: string;
  createdAt?: Date;
  utmCampaign?: string | null;
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  fbclid?: string | null;
  msclkid?: string | null;
  keyword?: string | null;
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

  const campaignPages = await runCampaignLandingPageRollupWithClient(client, {
    eventId,
    timezone,
    filters,
    lastTouch,
  });

  return {
    rows,
    truncated: aggregates.length > REPORT_EXPORT_LIMIT,
    campaignPages,
  };
}

function campaignPathMatches(
  path: string,
  eventSlug: string | undefined,
  pageSlug: string,
): boolean {
  const bare = path.split("?")[0] ?? path;
  if (bare.endsWith(`/c/${pageSlug}`)) return true;
  if (eventSlug && bare === `/events/${eventSlug}/c/${pageSlug}`) return true;
  return false;
}

function viewHasClickId(view: CampaignPageRollupView): boolean {
  return Boolean(
    view.gclid ||
      view.gbraid ||
      view.wbraid ||
      view.fbclid ||
      view.msclkid ||
      view.keyword,
  );
}

function instantMs(value: Date | string | undefined): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function viewIsOnOrBeforeRegistration(
  view: CampaignPageRollupView,
  registration: CampaignPageRollupRegistration,
): boolean {
  const viewAt = instantMs(view.createdAt);
  const registeredAt = instantMs(registration.createdAt);
  if (viewAt == null || registeredAt == null) return true;
  return viewAt <= registeredAt;
}

function viewQualifiesForPage(
  view: CampaignPageRollupView,
  page: CampaignPageRollupPage,
  eventSlug: string | undefined,
): { qualifies: boolean; viaClickId: boolean } {
  if (!campaignPathMatches(view.path, eventSlug, page.slug)) {
    return { qualifies: false, viaClickId: false };
  }
  const viaClickId = viewHasClickId(view);
  const campaign = page.utmCampaignDefault?.trim() || null;
  const viewCampaign = view.utmCampaign?.trim() || null;
  const viaUtm = Boolean(campaign && viewCampaign && campaign === viewCampaign);
  if (viaClickId || viaUtm) return { qualifies: true, viaClickId };
  return { qualifies: false, viaClickId: false };
}

function compareViewIds(
  left: string | undefined,
  right: string | undefined,
): number {
  if (left == null || right == null) return 0;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function winningCampaignPageForRegistration(
  registration: CampaignPageRollupRegistration,
  pages: CampaignPageRollupPage[],
  visitorViews: CampaignPageRollupView[],
  options: { lastTouch: boolean; eventSlug?: string },
): { page: CampaignPageRollupPage; viaClickId: boolean } | null {
  const candidates: {
    page: CampaignPageRollupPage;
    viaClickId: boolean;
    at: number;
    id: string | undefined;
    index: number;
  }[] = [];

  for (const [index, view] of visitorViews.entries()) {
    if (!viewIsOnOrBeforeRegistration(view, registration)) continue;
    const at = instantMs(view.createdAt) ?? index;
    for (const page of pages) {
      const match = viewQualifiesForPage(view, page, options.eventSlug);
      if (!match.qualifies) continue;
      candidates.push({
        page,
        viaClickId: match.viaClickId,
        at,
        id: view.id,
        index,
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((left, right) => {
    if (left.at !== right.at) return left.at - right.at;
    const byId = compareViewIds(left.id, right.id);
    if (byId !== 0) return byId;
    return left.index - right.index;
  });
  // Same first/last-touch convention as clickIdsFromPageViews: ordered
  // PageViews, earliest qualifying row is first-touch, latest is last-touch.
  // Equal timestamps break ties by PageView id (then input index).
  const winner = options.lastTouch
    ? candidates[candidates.length - 1]
    : candidates[0];
  return { page: winner.page, viaClickId: winner.viaClickId };
}

/**
 * Attribute each registration to at most one CampaignLandingPage.
 *
 * A registration attributes only via a qualifying PageView: the view
 * happened at or before registration, and the same row both matches the
 * page path and carries a click ID (or, with no click ID, that row's
 * utmCampaign matches the page default). No PageView → no campaign-page
 * credit, even if the registration's stored UTM campaign matches a page
 * default. When several pages qualify, first/last-touch follows createdAt
 * then PageView id — the same convention as lastTouchUtm* /
 * clickIdsFromPageViews.
 */
export function attributeRegistrationsToCampaignPages(
  pages: CampaignPageRollupPage[],
  registrations: CampaignPageRollupRegistration[],
  views: CampaignPageRollupView[],
  options: { lastTouch?: boolean; eventSlug?: string } = {},
): CampaignPageRollupRow[] {
  const lastTouch = Boolean(options.lastTouch);
  const viewsByVisitor = new Map<string, CampaignPageRollupView[]>();
  for (const view of views) {
    if (!view.visitorId) continue;
    const list = viewsByVisitor.get(view.visitorId) ?? [];
    list.push(view);
    viewsByVisitor.set(view.visitorId, list);
  }

  const countsByPageId = new Map<
    string,
    { registrations: number; clickIdRegistrations: number }
  >();
  for (const page of pages) {
    countsByPageId.set(page.id, { registrations: 0, clickIdRegistrations: 0 });
  }

  for (const registration of registrations) {
    const visitorViews = registration.attributionVisitorId
      ? (viewsByVisitor.get(registration.attributionVisitorId) ?? [])
      : [];
    const winner = winningCampaignPageForRegistration(
      registration,
      pages,
      visitorViews,
      { lastTouch, eventSlug: options.eventSlug },
    );
    if (!winner) continue;
    const counts = countsByPageId.get(winner.page.id);
    if (!counts) continue;
    counts.registrations += 1;
    if (winner.viaClickId) counts.clickIdRegistrations += 1;
  }

  return pages.map((page) => {
    const campaign = page.utmCampaignDefault?.trim() || null;
    const counts = countsByPageId.get(page.id) ?? {
      registrations: 0,
      clickIdRegistrations: 0,
    };
    return {
      pageId: page.id,
      slug: page.slug,
      title: page.title,
      utmCampaignDefault: campaign,
      registrations: counts.registrations,
      clickIdRegistrations: counts.clickIdRegistrations,
    };
  });
}

export async function runCampaignLandingPageRollupWithClient(
  client: PrismaClient,
  {
    eventId,
    timezone,
    filters,
    lastTouch,
    eventSlug,
  }: {
    eventId: string;
    timezone: string;
    filters: Record<string, string>;
    lastTouch?: boolean;
    eventSlug?: string;
  },
): Promise<CampaignPageRollupRow[]> {
  const range = attributionRegistrationRange(filters, timezone);
  const [pages, registrations, event] = await Promise.all([
    client.campaignLandingPage.findMany({
      where: { eventId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        slug: true,
        title: true,
        utmCampaignDefault: true,
      },
    }),
    client.registration.findMany({
      where: {
        eventId,
        status: { in: ["GROUP_RESERVED", "CONFIRMED", "CHECKED_IN"] },
        ...(range.from || range.through
          ? {
              createdAt: {
                ...(range.from ? { gte: range.from } : {}),
                ...(range.through ? { lt: range.through } : {}),
              },
            }
          : {}),
      },
      select: {
        id: true,
        createdAt: true,
        firstTouchUtmCampaign: true,
        lastTouchUtmCampaign: true,
        firstTouchClickIds: true,
        lastTouchClickIds: true,
        attributionVisitorId: true,
      },
    }),
    eventSlug
      ? Promise.resolve({ slug: eventSlug })
      : client.event.findUnique({
          where: { id: eventId },
          select: { slug: true },
        }),
  ]);

  if (pages.length === 0) return [];

  const visitorIds = registrations
    .map((row) => row.attributionVisitorId)
    .filter((id): id is string => Boolean(id));
  const views =
    visitorIds.length === 0
      ? []
      : await client.pageView.findMany({
          where: { eventId, visitorId: { in: visitorIds } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            visitorId: true,
            path: true,
            createdAt: true,
            utmCampaign: true,
            gclid: true,
            gbraid: true,
            wbraid: true,
            fbclid: true,
            msclkid: true,
            keyword: true,
          },
        });

  return attributeRegistrationsToCampaignPages(pages, registrations, views, {
    lastTouch,
    eventSlug: event?.slug ?? eventSlug,
  });
}
