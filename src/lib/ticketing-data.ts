/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { UNPAID_ORDER_HOLD_MS } from "@/app/(public)/events/[eventSlug]/register/inventory-policy";
import {
  Prisma,
  type PrismaClient,
  type RegistrationStatus,
} from '@prisma/client';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  pageCount,
  sliceCursorPage,
} from '@/lib/list-pagination';
import {
  DISCOUNT_CODE_PAGE_SIZE,
  REGISTRATION_PAGE_SIZE,
  type DiscountCodeQuery,
  type RegistrationQuery,
  type RegistrationSort,
} from '@/lib/ticketing-query';

export interface RegistrationListRow {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  ticketTypeId: string;
  ticketName: string;
  status: RegistrationStatus;
  discountCodeId: string | null;
  discountCode: string | null;
  amountPaidCents: number | null;
  createdAt: Date;
  checkInAt: Date | null;
  /** Use null when the registration email has never been verified. */
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  phone: string | null;
  smsConsent: boolean | null;
  /** Mark registrations created by approved media credentials. */
  isMediaCredential: boolean;
}

export interface DiscountCodeListRow {
  id: string;
  code: string;
  discountPercent: number | null;
  discountAmount: number | null;
  maxUses: number | null;
  isScholarship: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  completedUseCount: number;
  activeHoldCount: number;
  hasLinkedRecords: boolean;
  revenueCents: number;
  revenueUnavailableCount: number;
  discountBasisUnavailableCount: number;
  revenueForgoneLowerBoundCents: number;
}

export interface PaginatedResult<T> {
  rows: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Keyset cursor for the next page (registrations). Null when no more rows. */
  nextCursor?: string | null;
  hasMore?: boolean;
}

function registrationCursorValue(
  row: RegistrationListRow,
  sort: RegistrationSort,
  direction: 'asc' | 'desc'
): string {
  switch (sort) {
    case 'name':
      return `${(row.lastName ?? '').toLowerCase()}\u0000${(row.firstName ?? '').toLowerCase()}`;
    case 'email':
      return row.email.toLowerCase();
    case 'ticket':
      return row.ticketName.toLowerCase();
    case 'status':
      return row.status;
    case 'amount': {
      if (row.amountPaidCents === null) {
        return direction === 'asc' ? '2147483647' : '-2147483648';
      }
      return String(row.amountPaidCents);
    }
    case 'checked-in': {
      if (!row.checkInAt) {
        // Match coalesce extremes used in ORDER BY
        return direction === 'asc'
          ? '9999-12-31T23:59:59.999Z'
          : '0001-01-01T00:00:00.000Z';
      }
      return row.checkInAt.toISOString();
    }
    case 'registered':
    default:
      return row.createdAt.toISOString();
  }
}

function registrationKeysetFilter(query: RegistrationQuery): Prisma.Sql {
  if (!query.cursor) return Prisma.empty;
  const decoded = decodeKeysetCursor(query.cursor);
  if (!decoded || decoded.v === null) return Prisma.empty;

  const op = query.direction === 'asc' ? Prisma.sql`>` : Prisma.sql`<`;
  const expr = registrationSortExpr(query.sort, query.direction);

  if (query.sort === 'amount') {
    const n = Number.parseInt(decoded.v, 10);
    if (!Number.isSafeInteger(n)) return Prisma.empty;
    return Prisma.sql`AND (
      ${expr} ${op} ${n}
      OR (${expr} = ${n} AND id > ${decoded.id})
    )`;
  }

  if (query.sort === 'registered' || query.sort === 'checked-in') {
    const d = new Date(decoded.v);
    if (Number.isNaN(d.getTime())) return Prisma.empty;
    // For checked-in coalesced extremes, compare through the same expr.
    if (query.sort === 'registered') {
      return Prisma.sql`AND (
        "createdAt" ${op} ${d}
        OR ("createdAt" = ${d} AND id > ${decoded.id})
      )`;
    }
    return Prisma.sql`AND (
      ${expr} ${op} ${d}
      OR (${expr} = ${d} AND id > ${decoded.id})
    )`;
  }

  // Text / status sorts — compare the same expression used in ORDER BY
  return Prisma.sql`AND (
    ${expr} ${op} ${decoded.v}
    OR (${expr} = ${decoded.v} AND id > ${decoded.id})
  )`;
}

const registrationAmountSql = Prisma.sql`
  CASE
    WHEN r."isScholarship" = TRUE THEN 0
    WHEN r."isMediaCredential" = TRUE THEN 0
    WHEN gs.id IS NOT NULL AND go."paymentStatus"::text = 'PAID'
      THEN go."unitPriceCents"
    WHEN tor.id IS NOT NULL AND tor."paymentStatus"::text = 'PAID'
      THEN tor."amountCents"
    WHEN r."stripePaymentId" IS NOT NULL THEN r."paidAmountCents"
    ELSE NULL
  END
`;

interface DiscountCodeRawRow
  extends Omit<
    DiscountCodeListRow,
    | 'completedUseCount'
    | 'activeHoldCount'
    | 'revenueCents'
    | 'revenueUnavailableCount'
    | 'discountBasisUnavailableCount'
    | 'revenueForgoneLowerBoundCents'
  > {
  completedUseCount: bigint;
  activeHoldCount: bigint;
  revenueCents: bigint;
  revenueUnavailableCount: bigint;
  discountBasisUnavailableCount: bigint;
  revenueForgoneLowerBoundCents: bigint;
}

/**
 * Sort expressions use COALESCE so NULLS LAST is expressible as a total order
 * for keyset (cursor) pagination. Keep ORDER BY and keyset filters in sync.
 */
function registrationSortExpr(sort: RegistrationSort, direction: 'asc' | 'desc'): Prisma.Sql {
  if (sort === 'name') {
    // lower-case for stable text order; empty string sorts first on ASC / last on DESC via pad
    return Prisma.sql`lower(coalesce("lastName",'') || E'\\x00' || coalesce("firstName",''))`;
  }
  if (sort === 'email') {
    return Prisma.sql`lower(email)`;
  }
  if (sort === 'ticket') {
    return Prisma.sql`lower("ticketName")`;
  }
  if (sort === 'status') {
    return Prisma.sql`status::text`;
  }
  if (sort === 'amount') {
    // ASC: nulls last → treat as max int; DESC: nulls last → treat as min int
    return direction === 'asc'
      ? Prisma.sql`coalesce("amountPaidCents", 2147483647)`
      : Prisma.sql`coalesce("amountPaidCents", -2147483648)`;
  }
  if (sort === 'checked-in') {
    return direction === 'asc'
      ? Prisma.sql`coalesce("checkInAt", 'infinity'::timestamptz)`
      : Prisma.sql`coalesce("checkInAt", '-infinity'::timestamptz)`;
  }
  // registered — createdAt is non-null
  return Prisma.sql`"createdAt"`;
}

function registrationOrder(query: RegistrationQuery): Prisma.Sql {
  const direction =
    query.direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const expr = registrationSortExpr(query.sort, query.direction);
  // Tie-break on id ASC always so keyset (sortVal, id) is total and stable.
  return Prisma.sql`${expr} ${direction}, id ASC`;
}

function discountCodeOrder(query: DiscountCodeQuery): Prisma.Sql {
  const column = {
    code: Prisma.sql`code`,
    uses: Prisma.sql`"completedUseCount"`,
    revenue: Prisma.sql`"revenueForgoneLowerBoundCents"`,
    expiry: Prisma.sql`"expiresAt"`,
    created: Prisma.sql`"createdAt"`,
  }[query.sort];
  const direction =
    query.direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  return Prisma.sql`${column} ${direction} NULLS LAST, id ASC`;
}

function registrationWhere(
  eventId: string,
  query: RegistrationQuery
): Prisma.RegistrationWhereInput {
  return {
    eventId,
    ...(query.status === 'all' ? {} : { status: query.status }),
    ...(query.codeId ? { discountCodeId: query.codeId } : {}),
    ...(query.search
      ? {
          OR: [
            { firstName: { contains: query.search, mode: 'insensitive' } },
            { lastName: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
            {
              ticketType: {
                name: { contains: query.search, mode: 'insensitive' },
              },
            },
          ],
        }
      : {}),
  };
}

export async function getRegistrationPageWithClient(
  client: PrismaClient,
  eventId: string,
  query: RegistrationQuery
): Promise<PaginatedResult<RegistrationListRow>> {
  const total = await client.registration.count({
    where: registrationWhere(eventId, query),
  });
  const totalPages = pageCount(total, REGISTRATION_PAGE_SIZE);
  // Cursor is authoritative for deep pages; page is only used for "Page X of Y"
  // when the client still sends it (first page / tests).
  const page = query.cursor
    ? Math.min(Math.max(1, query.page), totalPages)
    : Math.min(Math.max(1, query.page || 1), totalPages);
  const statusFilter =
    query.status === 'all'
      ? Prisma.empty
      : Prisma.sql`AND r.status::text = ${query.status}`;
  const codeFilter = query.codeId
    ? Prisma.sql`AND r."discountCodeId" = ${query.codeId}`
    : Prisma.empty;
  const searchFilter = query.search
    ? Prisma.sql`AND (
        r."firstName" ILIKE ${`%${query.search}%`}
        OR r."lastName" ILIKE ${`%${query.search}%`}
        OR r.email ILIKE ${`%${query.search}%`}
        OR tt.name ILIKE ${`%${query.search}%`}
      )`
    : Prisma.empty;
  const orderBy = registrationOrder(query);
  const keyset = registrationKeysetFilter(query);
  const limit = REGISTRATION_PAGE_SIZE + 1;
  // Prefer keyset when a cursor is present. Fall back to OFFSET for deep links
  // / tests that only send `page` (still bounded; never unbounded findMany).
  const offset =
    query.cursor || page <= 1 ? 0 : (page - 1) * REGISTRATION_PAGE_SIZE;

  const rowsPlusOne = await client.$queryRaw<RegistrationListRow[]>(Prisma.sql`
    WITH "RegistrationRows" AS (
      SELECT
        r.id,
        r."firstName",
        r."lastName",
        r.email,
        r."ticketTypeId",
        tt.name AS "ticketName",
        r.status,
        r."discountCodeId",
        dc.code AS "discountCode",
        (${registrationAmountSql})::integer AS "amountPaidCents",
        r."createdAt",
        r."checkInAt",
        r."emailVerifiedAt",
        r."phoneVerifiedAt",
        r.phone,
        r."smsConsent",
        r."isMediaCredential"
      FROM "Registration" r
      INNER JOIN "TicketType" tt ON tt.id = r."ticketTypeId"
      LEFT JOIN "DiscountCode" dc ON dc.id = r."discountCodeId"
      LEFT JOIN "TicketOrder" tor ON tor.id = r."ticketOrderId"
      LEFT JOIN "GroupSeat" gs ON gs."registrationId" = r.id
      LEFT JOIN "GroupOrder" go ON go.id = gs."groupOrderId"
      WHERE r."eventId" = ${eventId}
        ${statusFilter}
        ${codeFilter}
        ${searchFilter}
    )
    SELECT *
    FROM "RegistrationRows"
    WHERE TRUE
      ${keyset}
    ORDER BY ${orderBy}
    LIMIT ${limit}
    OFFSET ${offset}
  `);

  const sliced = sliceCursorPage(
    rowsPlusOne,
    REGISTRATION_PAGE_SIZE,
    (row) =>
      encodeKeysetCursor({
        v: registrationCursorValue(row, query.sort, query.direction),
        id: row.id,
      })
  );

  return {
    rows: sliced.rows,
    page,
    pageSize: REGISTRATION_PAGE_SIZE,
    total,
    totalPages,
    nextCursor: sliced.nextCursor,
    hasMore: sliced.hasMore,
  };
}

export async function getDiscountCodePageWithClient(
  client: PrismaClient,
  eventId: string,
  query: DiscountCodeQuery,
  now: Date = new Date()
): Promise<PaginatedResult<DiscountCodeListRow>> {
  const codeWhere: Prisma.DiscountCodeWhereInput = {
    eventId,
    ...(query.codeId ? { id: query.codeId } : {}),
    ...(query.search
      ? { code: { contains: query.search, mode: 'insensitive' } }
      : {}),
  };
  const total = await client.discountCode.count({ where: codeWhere });
  const totalPages = pageCount(total, DISCOUNT_CODE_PAGE_SIZE);
  const page = Math.min(query.page, totalPages);
  const offset = (page - 1) * DISCOUNT_CODE_PAGE_SIZE;
  const idFilter = query.codeId
    ? Prisma.sql`AND dc.id = ${query.codeId}`
    : Prisma.empty;
  const searchFilter = query.search
    ? Prisma.sql`AND dc.code ILIKE ${`%${query.search}%`}`
    : Prisma.empty;
  const orderBy = discountCodeOrder(query);
  // Mirrors inventory-core's compatibility window for pre-expiry-column
  // PENDING registrations without relying on mutable ticket pricing.
  const unpaidHoldCutoff = new Date(now.getTime() - UNPAID_ORDER_HOLD_MS);
  const legacyHoldCutoff = new Date(now.getTime() - 45 * 60 * 1000);

  const rawRows = await client.$queryRaw<DiscountCodeRawRow[]>(Prisma.sql`
    WITH "CompletedRegistrationUsage" AS (
      SELECT
        r."discountCodeId",
        (${registrationAmountSql})::integer AS "recordedAmountCents",
        dc."discountPercent",
        dc."discountAmount",
        dc."isScholarship"
      FROM "Registration" r
      INNER JOIN "DiscountCode" dc ON dc.id = r."discountCodeId"
      LEFT JOIN "TicketOrder" tor ON tor.id = r."ticketOrderId"
      LEFT JOIN "GroupSeat" gs ON gs."registrationId" = r.id
      LEFT JOIN "GroupOrder" go ON go.id = gs."groupOrderId"
      WHERE r."eventId" = ${eventId}
        AND r."discountCodeId" IS NOT NULL
        AND r.status::text IN ('GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN')
    ),
    "DiscountUsage" AS (
      SELECT
        cru."discountCodeId",
        COUNT(*)::bigint AS "completedUseCount",
        COUNT(*) FILTER (
          WHERE cru."recordedAmountCents" IS NULL
        )::bigint AS "revenueUnavailableCount",
        COUNT(*) FILTER (
          WHERE cru."recordedAmountCents" IS NULL
            OR cru."isScholarship" = TRUE
            OR cru."discountPercent" >= 100
            OR (
              cru."discountAmount" > 0
              AND cru."recordedAmountCents" = 0
            )
        )::bigint AS "discountBasisUnavailableCount",
        COALESCE(SUM(cru."recordedAmountCents"::bigint), 0)::bigint
          AS "revenueCents",
        COALESCE(SUM(
          CASE
            WHEN cru."recordedAmountCents" IS NULL THEN 0
            WHEN cru."discountPercent" > 0
              AND cru."discountPercent" < 100 THEN
              CEIL(
                cru."recordedAmountCents"::numeric
                * cru."discountPercent"
                / (100 - cru."discountPercent")
              )::bigint
            WHEN cru."discountAmount" > 0
              AND cru."recordedAmountCents" > 0 THEN
              cru."discountAmount"::bigint
            ELSE 0
          END
        ), 0)::bigint AS "revenueForgoneLowerBoundCents"
      FROM "CompletedRegistrationUsage" cru
      GROUP BY cru."discountCodeId"
    ),
    "ActiveDiscountHolds" AS (
      SELECT
        r."discountCodeId",
        COUNT(*)::bigint AS "activeHoldCount"
      FROM "Registration" r
      WHERE r."eventId" = ${eventId}
        AND r."discountCodeId" IS NOT NULL
        AND r.status::text = 'PENDING'
        AND r."createdAt" > ${unpaidHoldCutoff}
        AND (
          r."inventoryExpiresAt" > ${now}
          OR (
            r."inventoryExpiresAt" IS NULL
            AND r."createdAt" > ${legacyHoldCutoff}
          )
        )
      GROUP BY r."discountCodeId"
    )
    SELECT
      dc.id,
      dc.code,
      dc."discountPercent",
      dc."discountAmount",
      dc."maxUses",
      dc."isScholarship",
      dc."expiresAt",
      dc."createdAt",
      COALESCE(du."completedUseCount", 0)::bigint AS "completedUseCount",
      COALESCE(adh."activeHoldCount", 0)::bigint AS "activeHoldCount",
      (
        EXISTS (
          SELECT 1
          FROM "Registration" linked_registration
          WHERE linked_registration."eventId" = ${eventId}
            AND linked_registration."discountCodeId" = dc.id
        )
        OR EXISTS (
          SELECT 1
          FROM "ScholarshipApplication" linked_scholarship
          WHERE linked_scholarship."eventId" = ${eventId}
            AND linked_scholarship."discountCodeId" = dc.id
        )
        OR EXISTS (
          SELECT 1
          FROM "GroupOrder" linked_group_order
          WHERE linked_group_order."eventId" = ${eventId}
            AND linked_group_order."discountCodeId" = dc.id
        )
      ) AS "hasLinkedRecords",
      COALESCE(du."revenueCents", 0)::bigint AS "revenueCents",
      COALESCE(du."revenueUnavailableCount", 0)::bigint
        AS "revenueUnavailableCount",
      COALESCE(du."discountBasisUnavailableCount", 0)::bigint
        AS "discountBasisUnavailableCount",
      COALESCE(du."revenueForgoneLowerBoundCents", 0)::bigint
        AS "revenueForgoneLowerBoundCents"
    FROM "DiscountCode" dc
    LEFT JOIN "DiscountUsage" du ON du."discountCodeId" = dc.id
    LEFT JOIN "ActiveDiscountHolds" adh ON adh."discountCodeId" = dc.id
    WHERE dc."eventId" = ${eventId}
      ${idFilter}
      ${searchFilter}
    ORDER BY ${orderBy}
    LIMIT ${DISCOUNT_CODE_PAGE_SIZE}
    OFFSET ${offset}
  `);

  const rows = rawRows.map((row) => ({
    ...row,
    completedUseCount: Number(row.completedUseCount),
    activeHoldCount: Number(row.activeHoldCount),
    revenueCents: Number(row.revenueCents),
    revenueUnavailableCount: Number(row.revenueUnavailableCount),
    discountBasisUnavailableCount: Number(
      row.discountBasisUnavailableCount
    ),
    revenueForgoneLowerBoundCents: Number(
      row.revenueForgoneLowerBoundCents
    ),
  }));

  return {
    rows,
    page,
    pageSize: DISCOUNT_CODE_PAGE_SIZE,
    total,
    totalPages,
  };
}
