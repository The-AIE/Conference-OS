/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { Prisma, type CrmContactCollision, type PrismaClient } from "@prisma/client";
import { CRM_COLLISION_SNAPSHOT_SELECT, type CrmCollisionSnapshot } from "./collision-snapshot";

export const CRM_COLLISION_QUEUE_CEILING = 5_000;

// PostgreSQL enforces the scalar snapshot types/nullability. Its text[] columns,
// unlike the snapshot's string[], allow NULL, null elements and multiple dimensions.
// Nonstandard lower bounds also cannot round-trip through Prisma's exact claim.
const usableSnapshot = Prisma.join(["incomingTags", "incomingRoleHints"].map(name => {
  const field = Prisma.raw(`"${name}"`); // Fixed column names, never request input.
  return Prisma.sql`(${field} IS NOT NULL
    AND (cardinality(${field}) = 0 OR (array_ndims(${field}) = 1 AND array_lower(${field}, 1) = 1))
    AND NOT EXISTS (SELECT 1 FROM unnest(${field}) AS item WHERE item IS NULL))`;
}), " AND ");

type CollisionDecisionRow = Pick<CrmContactCollision, keyof CrmCollisionSnapshot |
  "id" | "organizationId" | "status" | "incomingSubjectKind" | "incomingSubjectKindKey" | "incomingSubjectId">;

/** Classify and load in one statement/snapshot; never send malformed arrays to the decoder.
 * JSON carries only usable rows. The decision consumes scalar/list fields, not serialized dates.
 * undefined means missing/out of scope; null means present but needing repair.
 */
export async function readCrmCollisionDecision(db: PrismaClient, collisionId: string, organizationId: string) {
  const [found] = await db.$queryRaw<{ row: CollisionDecisionRow | null }[]>(Prisma.sql`
    SELECT CASE WHEN (${usableSnapshot}) THEN to_jsonb(c) ELSE NULL END AS row
    FROM "CrmContactCollision" c WHERE "id" = ${collisionId} AND "organizationId" = ${organizationId}`);
  return found?.row;
}

export async function readCrmCollisionQueue(db: PrismaClient, organizationId: string) {
  // Keep classification, count and selected rows on one database snapshot. This
  // prevents a concurrent import from replacing a classified row before decoding.
  return db.$transaction(async tx => {
    const scope = Prisma.sql`"organizationId" = ${organizationId} AND "status" IN ('open', 'skipped')`;
    const ids = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT "id" FROM "CrmContactCollision" WHERE ${scope} AND ${usableSnapshot}
      ORDER BY "status" ASC, "createdAt" DESC, "id" ASC LIMIT ${CRM_COLLISION_QUEUE_CEILING + 1}`);
    const [repair] = await tx.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*) FROM "CrmContactCollision" WHERE ${scope} AND NOT (${usableSnapshot})`);
    const rows = await tx.crmContactCollision.findMany({
      where: { organizationId, id: { in: ids.map(row => row.id) } },
      orderBy: [{ status: "asc" }, { createdAt: "desc" }, { id: "asc" }],
      take: CRM_COLLISION_QUEUE_CEILING + 1,
      select: { id: true, status: true, ...CRM_COLLISION_SNAPSHOT_SELECT, createdAt: true },
    });
    return { rows, needsRepair: Number(repair.count) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
