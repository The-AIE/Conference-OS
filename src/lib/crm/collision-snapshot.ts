/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { z } from "zod";

// One field contract drives the listing projection, fingerprint, and atomic claim.
// Required nullable fields must never become Prisma's undefined (unconstrained) predicates.
const snapshotSchema = z.object({
  incomingEmail: z.string(),
  incomingFirstName: z.string().nullable(),
  incomingLastName: z.string().nullable(),
  incomingCompanyName: z.string().nullable(),
  incomingJobTitle: z.string().nullable(),
  incomingPhone: z.string().nullable(),
  incomingEventId: z.string().nullable(),
  incomingTags: z.array(z.string()),
  incomingRoleHints: z.array(z.string()),
  existingFirstName: z.string().nullable(),
  existingLastName: z.string().nullable(),
  source: z.string(),
  sourceLabel: z.string().nullable(),
});
export type CrmCollisionSnapshot = z.infer<typeof snapshotSchema>;

export const CRM_COLLISION_SNAPSHOT_SELECT = Object.fromEntries(
  Object.keys(snapshotSchema.shape).map(field => [field, true]),
) as { [Field in keyof CrmCollisionSnapshot]: true } satisfies Prisma.CrmContactCollisionSelect;

function snapshot(input: unknown): CrmCollisionSnapshot {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid collision snapshot — refresh and try again.");
  return parsed.data;
}

export function crmCollisionSnapshotFingerprint(input: unknown): string {
  // JSON preserves null, empty strings, array order, and embedded delimiters exactly.
  return JSON.stringify(snapshot(input));
}

export function crmCollisionSnapshotWhere(input: unknown): Prisma.CrmContactCollisionWhereInput {
  return Object.fromEntries(Object.entries(snapshot(input)).map(([field, value]) => [
    field, Array.isArray(value) ? { equals: value } : value,
  ]));
}
