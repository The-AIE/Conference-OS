/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { Prisma, type RegistrationStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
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
  amountPaidCents: number;
  createdAt: Date;
  checkInAt: Date | null;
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
  usageCount: number;
  revenueCents: number;
  revenueForgoneCents: number;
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
    WHEN r."isScholarship" = TRUE
      OR tt."isScholarship" = TRUE
      OR tt."isComped" = TRUE THEN 0
    WHEN gs.id IS NOT NULL AND go."paymentStatus"::text = 'PAID'
      THEN go."unitPriceCents"
    WHEN tor.id IS NOT NULL AND tor."paymentStatus"::text = 'PAID'
      THEN tor."amountCents"
    WHEN r."stripePaymentId" IS NOT NULL THEN
      CASE
        WHEN dc."discountPercent" IS NOT NULL
          THEN (tt.price * (100 - dc."discountPercent")) / 100
        WHEN dc."discountAmount" IS NOT NULL
          THEN GREATEST(0, tt.price - dc."discountAmount")
        ELSE tt.price
      END
    ELSE 0
  END
`;

const discountedUnitSql = Prisma.sql`
  CASE
    WHEN gs.id IS NOT NULL THEN go."unitPriceCents"
    WHEN dc."discountPercent" IS NOT NULL
      THEN (tt.price * (100 - dc."discountPercent")) / 100
    WHEN dc."discountAmount" IS NOT NULL
      THEN GREATEST(0, tt.price - dc."discountAmount")
    ELSE tt.price
  END
`;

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
    uses: Prisma.sql`"usageCount"`,
    revenue: Prisma.sql`"revenueForgoneCents"`,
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

export async function getRegistrationPage(
  eventId: string,
  query: RegistrationQuery
): Promise<PaginatedResult<RegistrationListRow>> {
  const total = await prisma.registration.count({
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

  const rows = await prisma.$queryRaw<RegistrationListRow[]>(Prisma.sql`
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
        r."checkInAt"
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

export async function getDiscountCodePage(
  eventId: string,
  query: DiscountCodeQuery
): Promise<PaginatedResult<DiscountCodeListRow>> {
  const codeWhere: Prisma.DiscountCodeWhereInput = {
    eventId,
    ...(query.codeId ? { id: query.codeId } : {}),
    ...(query.search
      ? { code: { contains: query.search, mode: 'insensitive' } }
      : {}),
  };
  const total = await prisma.discountCode.count({ where: codeWhere });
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

  const rows = await prisma.$queryRaw<DiscountCodeListRow[]>(Prisma.sql`
    WITH "DiscountUsage" AS (
      SELECT
        r."discountCodeId",
        COUNT(*)::integer AS "usageCount",
        COALESCE(SUM((${registrationAmountSql})::integer), 0)::integer
          AS "revenueCents",
        COALESCE(SUM(
          CASE
            WHEN r."isScholarship" = TRUE
              OR tt."isScholarship" = TRUE
              OR tt."isComped" = TRUE THEN 0
            ELSE GREATEST(0, tt.price - (${discountedUnitSql})::integer)
          END
        ), 0)::integer AS "revenueForgoneCents"
      FROM "Registration" r
      INNER JOIN "TicketType" tt ON tt.id = r."ticketTypeId"
      LEFT JOIN "DiscountCode" dc ON dc.id = r."discountCodeId"
      LEFT JOIN "TicketOrder" tor ON tor.id = r."ticketOrderId"
      LEFT JOIN "GroupSeat" gs ON gs."registrationId" = r.id
      LEFT JOIN "GroupOrder" go ON go.id = gs."groupOrderId"
      WHERE r."eventId" = ${eventId}
        AND r."discountCodeId" IS NOT NULL
        AND r.status::text IN ('GROUP_RESERVED', 'CONFIRMED', 'CHECKED_IN')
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
      COALESCE(du."usageCount", 0)::integer AS "usageCount",
      COALESCE(du."revenueCents", 0)::integer AS "revenueCents",
      COALESCE(du."revenueForgoneCents", 0)::integer
        AS "revenueForgoneCents"
    FROM "DiscountCode" dc
    LEFT JOIN "DiscountUsage" du ON du."discountCodeId" = dc.id
    WHERE dc."eventId" = ${eventId}
      ${idFilter}
      ${searchFilter}
    ORDER BY ${orderBy}
    LIMIT ${DISCOUNT_CODE_PAGE_SIZE}
    OFFSET ${offset}
  `);

  return {
    rows,
    page,
    pageSize: DISCOUNT_CODE_PAGE_SIZE,
    total,
    totalPages,
  };
}
