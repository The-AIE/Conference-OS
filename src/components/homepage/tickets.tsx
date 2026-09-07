/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from "react";
import type { HomeRenderContext } from "@/components/homepage-renderers";
import { getTicketInventoryCounts } from "@/app/(public)/events/[eventSlug]/register/inventory";
import { hasExternalTicketConfigured } from "@/lib/external-ticket";
import type {
  SectionData,
  SectionDataLoader,
} from "@/lib/homepage-section-data";
import { createLogger } from "@/lib/logger";
import {
  annotatePublicTicketsWithLadders,
  isPubliclyPurchasableTicketType,
  publicCatalogTicketTypeWhere,
  type PublicLadderTicket,
} from "@/lib/public-tickets";
import { formatCentsUsd } from "@/lib/ticket-price";
import { formatEventDateInTimeZone } from "@/lib/ticket-refund-deadline";

const log = createLogger("homepage-tickets");
const MISSING = Symbol("missing-own-property");

export interface TicketsConfig {
  publishFloorPrice: boolean;
  publishOnSaleDate: boolean;
}

export interface HomepageTicketPublication {
  floorPriceCents?: number;
  onSaleDate?: string;
  timezone?: string;
}

declare module "@/lib/homepage-section-data" {
  interface SectionData {
    ticketPublication?: Readonly<HomepageTicketPublication>;
  }
}

interface TicketPublicationRow extends PublicLadderTicket {
  price: number;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
}

type TicketClaim =
  | { kind: "price"; label: string; value: string }
  | { kind: "date"; iso: string; label: string; value: string };

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  try {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}

function readOwn(value: object, key: PropertyKey): unknown | typeof MISSING {
  try {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return MISSING;
    return Reflect.get(value, key);
  } catch {
    return MISSING;
  }
}

function readOwnTrue(value: unknown, key: keyof TicketsConfig): boolean {
  if (!isRecord(value)) return false;
  return readOwn(value, key) === true;
}

/** Empty, false, malformed, and inherited values never opt a tenant in. */
export function parseTicketsConfig(config: unknown): TicketsConfig | null {
  const publishFloorPrice = readOwnTrue(config, "publishFloorPrice");
  const publishOnSaleDate = readOwnTrue(config, "publishOnSaleDate");
  if (!publishFloorPrice && !publishOnSaleDate) return null;
  return { publishFloorPrice, publishOnSaleDate };
}

function requestedPublications(
  configs: readonly Record<string, unknown>[] | undefined,
): TicketsConfig | null {
  try {
    if (!Array.isArray(configs)) return null;
    let publishFloorPrice = false;
    let publishOnSaleDate = false;
    for (const config of configs) {
      const parsed = parseTicketsConfig(config);
      publishFloorPrice ||= parsed?.publishFloorPrice === true;
      publishOnSaleDate ||= parsed?.publishOnSaleDate === true;
    }
    if (!publishFloorPrice && !publishOnSaleDate) return null;
    return { publishFloorPrice, publishOnSaleDate };
  } catch {
    return null;
  }
}

function readTicketPublication(
  ctx: unknown,
): Record<PropertyKey, unknown> | null {
  if (!isRecord(ctx)) return null;
  const sectionData = readOwn(ctx, "sectionData");
  if (sectionData === MISSING || !isRecord(sectionData)) return null;
  const publication = readOwn(sectionData, "ticketPublication");
  return publication !== MISSING && isRecord(publication) ? publication : null;
}

function readFloorPrice(publication: object): number | null {
  const value = readOwn(publication, "floorPriceCents");
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function readOnSaleDate(
  publication: object,
  now: Date,
): { iso: string; label: string } | null {
  const rawDate = readOwn(publication, "onSaleDate");
  const rawTimezone = readOwn(publication, "timezone");
  if (typeof rawDate !== "string" || typeof rawTimezone !== "string") {
    return null;
  }
  const instant = new Date(rawDate);
  if (
    !Number.isFinite(instant.getTime()) ||
    instant.getTime() <= now.getTime()
  ) {
    return null;
  }
  const label = formatEventDateInTimeZone(instant, rawTimezone);
  return label ? { iso: instant.toISOString(), label } : null;
}

function resolveTicketClaims(
  config: TicketsConfig,
  ctx: HomeRenderContext,
  now: Date = new Date(),
): TicketClaim[] {
  const publication = readTicketPublication(ctx);
  if (!publication) return [];

  const claims: TicketClaim[] = [];
  if (config.publishFloorPrice) {
    const floorPriceCents = readFloorPrice(publication);
    if (floorPriceCents !== null) {
      claims.push({
        kind: "price",
        label: "Starting ticket price",
        value: formatCentsUsd(floorPriceCents),
      });
    }
  }
  if (config.publishOnSaleDate) {
    const onSale = readOnSaleDate(publication, now);
    if (onSale) {
      claims.push({
        kind: "date",
        iso: onSale.iso,
        label: "Ticket sales open",
        value: onSale.label,
      });
    }
  }
  return claims;
}

function TicketsSection({ claims }: { claims: readonly TicketClaim[] }) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="bg-space-900 py-24 sm:py-32"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <h2
          id={headingId}
          className="text-balance text-4xl font-medium text-white sm:text-6xl"
        >
          Tickets
        </h2>
        <dl className="mt-10 grid gap-4 sm:grid-cols-2">
          {claims.map((claim) => (
            <div
              key={claim.kind}
              className="rounded-[18px] bg-white/[0.04] p-6"
            >
              <dt className="text-sm font-medium text-white/60">
                {claim.label}
              </dt>
              <dd className="mt-2 text-3xl font-medium text-white">
                {claim.kind === "date" ? (
                  <time dateTime={claim.iso}>{claim.value}</time>
                ) : (
                  claim.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

export function renderTickets(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parseTicketsConfig(config);
  if (!parsed) return null;
  const claims = resolveTicketClaims(parsed, ctx);
  return claims.length > 0 ? <TicketsSection claims={claims} /> : null;
}

function usablePublicCatalogRow(row: TicketPublicationRow): boolean {
  return (
    isPubliclyPurchasableTicketType(row) &&
    Number.isSafeInteger(row.price) &&
    row.price >= 0
  );
}

function futureSaleStart(row: TicketPublicationRow, now: Date): Date | null {
  if (!isPubliclyPurchasableTicketType(row)) return null;
  const value = row.saleStartsAt;
  if (
    !(value instanceof Date) ||
    !Number.isFinite(value.getTime()) ||
    value.getTime() <= now.getTime()
  ) {
    return null;
  }

  const saleEndsAt = row.saleEndsAt;
  if (saleEndsAt === null) return value;
  return saleEndsAt instanceof Date &&
    Number.isFinite(saleEndsAt.getTime()) &&
    saleEndsAt.getTime() > now.getTime() &&
    saleEndsAt.getTime() > value.getTime()
    ? value
    : null;
}

function publicCatalogSaleHasStarted(
  row: TicketPublicationRow,
  now: Date,
): boolean {
  if (!isPubliclyPurchasableTicketType(row)) return false;
  const value = row.saleStartsAt;
  return (
    value === null ||
    (value instanceof Date &&
      Number.isFinite(value.getTime()) &&
      value.getTime() <= now.getTime())
  );
}

function databaseErrorCode(error: unknown): string | null {
  if (!isRecord(error)) return null;
  const code = readOwn(error, "code");
  return typeof code === "string" ? code : null;
}

export const loadTicketsData: SectionDataLoader = async (
  { featuredEventId },
  configs,
) => {
  const requested = requestedPublications(configs);
  if (!featuredEventId || !requested) return {};

  try {
    const { prisma } = await import("@/lib/db");
    const event = await prisma.event.findUnique({
      where: { id: featuredEventId },
      select: {
        externalTicketUrl: true,
        timezone: true,
        ticketTypes: {
          where: publicCatalogTicketTypeWhere(),
          select: {
            id: true,
            price: true,
            quantity: true,
            isComped: true,
            isScholarship: true,
            saleStartsAt: true,
            saleEndsAt: true,
            tierGroup: true,
            tierOrder: true,
            tierProgressionRule: true,
          },
        },
      },
    });
    if (!event || hasExternalTicketConfigured(event.externalTicketUrl)) {
      return {};
    }

    const now = new Date();
    const rows = event.ticketTypes as TicketPublicationRow[];
    const publication: HomepageTicketPublication = {};
    const inventory = await getTicketInventoryCounts(
      rows,
      { eventId: featuredEventId },
      now,
    );
    const annotated = annotatePublicTicketsWithLadders(
      rows,
      new Map(
        [...inventory.entries()].map(([id, count]) => [
          id,
          { occupied: count.occupied, remaining: count.remaining },
        ]),
      ),
      now,
    );

    if (requested.publishFloorPrice) {
      const prices = annotated
        .filter((row) => row.purchasable && usablePublicCatalogRow(row))
        .map((row) => row.price);
      if (prices.length > 0) publication.floorPriceCents = Math.min(...prices);
    }

    if (
      requested.publishOnSaleDate &&
      !rows.some((row) => publicCatalogSaleHasStarted(row, now))
    ) {
      const starts = rows.flatMap((row) => {
        const value = futureSaleStart(row, now);
        return value ? [value] : [];
      });
      starts.sort((a, b) => a.getTime() - b.getTime());
      if (starts[0]) {
        publication.onSaleDate = starts[0].toISOString();
        publication.timezone = event.timezone;
      }
    }

    return Object.keys(publication).length > 0
      ? ({ ticketPublication: publication } satisfies Partial<SectionData>)
      : {};
  } catch (error) {
    const code = databaseErrorCode(error);
    if (code === "P2021" || code === "P2022") {
      log.warn("ticket publication storage unavailable", { code });
      return {};
    }
    throw error;
  }
};
