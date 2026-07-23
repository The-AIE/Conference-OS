/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import {
  Prisma,
  type PrismaClient,
  type RegistrationStatus,
} from '@prisma/client';
import {
  DISCOUNT_CODE_PAGE_SIZE,
  REGISTRATION_PAGE_SIZE,
  pageCount,
  type DiscountCodeQuery,
  type RegistrationQuery,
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
  /** #290: null when never verified */
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  phone: string | null;
  smsConsent: boolean | null;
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
}

const registrationAmountSql = Prisma.sql`
  CASE
    WHEN r."isScholarship" = TRUE THEN 0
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

function registrationOrder(query: RegistrationQuery): Prisma.Sql {
  const direction =
    query.direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  if (query.sort === 'name') {
    return Prisma.sql`"lastName" ${direction} NULLS LAST, "firstName" ${direction} NULLS LAST, id ASC`;
  }
  const column = {
    email: Prisma.sql`email`,
    ticket: Prisma.sql`"ticketName"`,
    status: Prisma.sql`status`,
    amount: Prisma.sql`"amountPaidCents"`,
    registered: Prisma.sql`"createdAt"`,
    'checked-in': Prisma.sql`"checkInAt"`,
  }[query.sort];
  return Prisma.sql`${column} ${direction} NULLS LAST, id ASC`;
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
  const page = Math.min(query.page, totalPages);
  const offset = (page - 1) * REGISTRATION_PAGE_SIZE;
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

  const rows = await client.$queryRaw<RegistrationListRow[]>(Prisma.sql`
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
        r."smsConsent"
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
    ORDER BY ${orderBy}
    LIMIT ${REGISTRATION_PAGE_SIZE}
    OFFSET ${offset}
  `);

  return {
    rows,
    page,
    pageSize: REGISTRATION_PAGE_SIZE,
    total,
    totalPages,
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
