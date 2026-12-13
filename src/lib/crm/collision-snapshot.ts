/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

// One private field contract drives the database select, fingerprint, and atomic claim.
// The browser projection is a separate explicit allowlist in collision-review-row.ts.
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

function snapshotJson(input: unknown): string {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid collision snapshot — refresh and try again.");
  // Schema order canonicalizes keys; JSON preserves null, empty strings and array order/multiplicity.
  return JSON.stringify(parsed.data);
}

export function crmCollisionSnapshotFingerprint(input: unknown): string {
  return createHash("sha256").update(snapshotJson(input)).digest("hex");
}

export function crmCollisionSnapshotWhere(input: unknown): Prisma.CrmContactCollisionWhereInput {
  // Build the predicate from the very same preimage as the digest, including future schema fields.
  const snapshot = JSON.parse(snapshotJson(input)) as CrmCollisionSnapshot;
  return Object.fromEntries(Object.entries(snapshot).map(([field, value]) => [
    field, Array.isArray(value) ? { equals: value } : value,
  ]));
}
