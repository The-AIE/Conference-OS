/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { createLogger } from "@/lib/logger";

const log = createLogger("crm-collision-snapshot");

// One field authority: parsing preserves schema order and exact stored values.
const exactList = z.array(z.string());
type SnapshotField = z.ZodString | z.ZodNullable<z.ZodString> | typeof exactList;

const snapshotSchema = z.object({
  incomingEmail: z.string(),
  incomingFirstName: z.string().nullable(),
  incomingLastName: z.string().nullable(),
  incomingCompanyName: z.string().nullable(),
  incomingJobTitle: z.string().nullable(),
  incomingPhone: z.string().nullable(),
  incomingEventId: z.string().nullable(),
  incomingTags: exactList,
  incomingRoleHints: exactList,
  existingFirstName: z.string().nullable(),
  existingLastName: z.string().nullable(),
  source: z.string(),
  sourceLabel: z.string().nullable(),
} satisfies Record<string, SnapshotField>);
export type CrmCollisionSnapshot = z.infer<typeof snapshotSchema>;

// The enum record validates all generated keys and values at runtime, and its inferred
// exhaustive type is checked against Prisma. No assertion can conceal a missing field.
export const CRM_COLLISION_SNAPSHOT_SELECT = z.record(snapshotSchema.keyof(), z.literal(true)).parse(
  Object.assign({}, ...snapshotSchema.keyof().options.map(field => ({ [field]: true }))),
) satisfies { [Field in keyof CrmCollisionSnapshot]: true } satisfies Prisma.CrmContactCollisionSelect;

function parseSnapshot(input: unknown): CrmCollisionSnapshot {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid collision snapshot — refresh and try again.");
  return parsed.data;
}

/** One privacy boundary for stored snapshots, including exceptions raised while reading them. */
export function safeParseCrmCollisionSnapshot(input: unknown, collisionId: string): CrmCollisionSnapshot | null {
  try {
    return parseSnapshot(input);
  } catch {
    // Never include exception text, validation details, snapshots or tokens in this signal.
    log.warn("Invalid collision snapshot", { collisionId, code: "CRM_COLLISION_SNAPSHOT_INVALID" });
    return null;
  }
}

// v2 versions the wire token, not the JSON preimage. Deployment intentionally
// invalidates unversioned/v1 in-flight reviews, including unchanged exact-JSON digests.
const SNAPSHOT_VERSION = "v2";
export const CRM_COLLISION_UNUSABLE = "Stored collision details are unusable. Reload the queue; if this persists, contact an organizer.";
const reviewTokenSchema = z.string().brand<"CrmCollisionReviewToken">();

export type CrmCollisionReviewToken = z.infer<typeof reviewTokenSchema>;

/** Canonical validation at the production service boundary, before collision access. */
export function validateCrmCollisionReviewToken(input: unknown):
  | { ok: true; fingerprint: CrmCollisionReviewToken }
  | { ok: false; error: string } {
  if (input == null || (typeof input === "string" && !input.trim())) {
    return { ok: false, error: "Missing snapshot fingerprint — refresh and try again." };
  }
  const match = typeof input === "string" ? /^(?:v([1-9][0-9]*):)?[a-f0-9]{64}$/.exec(input) : null;
  if (!match) return { ok: false, error: "Invalid snapshot fingerprint — refresh and try again." };
  // Unversioned tokens and v1 belong to the old review protocol. No compatibility path.
  const version = match[1] ? `v${match[1]}` : undefined;
  if (!version || version === "v1") {
    return { ok: false, error: "This review token is old — reload the collision queue and try again." };
  }
  if (version !== SNAPSHOT_VERSION) {
    return { ok: false, error: "This review token version is unsupported — reload the collision queue and try again." };
  }
  return { ok: true, fingerprint: reviewTokenSchema.parse(input) };
}

function snapshotToken(snapshot: CrmCollisionSnapshot): CrmCollisionReviewToken {
  // Schema order canonicalizes keys; JSON preserves null and ordered list multiplicity.
  return reviewTokenSchema.parse(`${SNAPSHOT_VERSION}:${createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")}`);
}

export function crmCollisionSnapshotFingerprint(input: unknown): CrmCollisionReviewToken {
  return snapshotToken(parseSnapshot(input));
}

export function crmCollisionSnapshotWhere(snapshot: CrmCollisionSnapshot) {
  return {
    ...snapshot,
    incomingTags: { equals: snapshot.incomingTags },
    incomingRoleHints: { equals: snapshot.incomingRoleHints },
  } satisfies { [Field in keyof CrmCollisionSnapshot]: CrmCollisionSnapshot[Field] extends string[]
    ? { equals: string[] } : CrmCollisionSnapshot[Field] } satisfies Prisma.CrmContactCollisionWhereInput;
}

/** Validate once; carry the same typed snapshot into the atomic compare-and-claim. */
export function checkCrmCollisionSnapshotFreshness(
  row: CrmCollisionSnapshot & { id: string },
  expectedSnapshotFingerprint: CrmCollisionReviewToken,
): { ok: true; snapshot: CrmCollisionSnapshot } | { ok: false; error: string } {
  const stale = { ok: false, error: "This collision's details changed since you loaded it — refresh and try again." } satisfies { ok: false; error: string };
  const snapshot = safeParseCrmCollisionSnapshot(row, row.id);
  if (!snapshot) return { ok: false, error: CRM_COLLISION_UNUSABLE };
  if (snapshotToken(snapshot) !== expectedSnapshotFingerprint) return stale;
  return { ok: true, snapshot };
}
