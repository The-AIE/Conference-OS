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

// Each field declares its exact storage-to-predicate codec once. Scalars are identity
// codecs; ordered lists become Prisma equals predicates without normalization.
const exactList = z.codec(z.array(z.string()), z.object({ equals: z.array(z.string()) }), {
  decode: equals => ({ equals }), encode: predicate => predicate.equals,
});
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
export type CrmCollisionSnapshot = z.input<typeof snapshotSchema>;

// The enum record validates all generated keys and values at runtime, and its inferred
// exhaustive type is checked against Prisma. No assertion can conceal a missing field.
export const CRM_COLLISION_SNAPSHOT_SELECT = z.record(snapshotSchema.keyof(), z.literal(true)).parse(
  Object.assign({}, ...snapshotSchema.keyof().options.map(field => ({ [field]: true }))),
) satisfies { [Field in keyof CrmCollisionSnapshot]: true } satisfies Prisma.CrmContactCollisionSelect;

function parseSnapshot(input: unknown): CrmCollisionSnapshot {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid collision snapshot — refresh and try again.");
  return z.encode(snapshotSchema, parsed.data);
}

const SNAPSHOT_VERSION = "v2";
const reviewTokenSchema = z.string().brand<"CrmCollisionReviewToken">();

export type CrmCollisionReviewToken = z.infer<typeof reviewTokenSchema>;

/** Canonical validation at every public decision boundary, before collision access. */
export function validateCrmCollisionReviewToken(input: unknown):
  | { ok: true; fingerprint: z.infer<typeof reviewTokenSchema> }
  | { ok: false; error: string } {
  if (input == null || (typeof input === "string" && !input.trim())) {
    return { ok: false, error: "Missing snapshot fingerprint — refresh and try again." };
  }
  const match = typeof input === "string" ? /^(?:v([1-9][0-9]*):)?[a-f0-9]{64}$/.exec(input) : null;
  if (!match || match[0] !== input) return { ok: false, error: "Invalid snapshot fingerprint — refresh and try again." };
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
  return snapshotSchema.parse(snapshot) satisfies z.output<typeof snapshotSchema> satisfies Prisma.CrmContactCollisionWhereInput;
}

/** Validate once; carry the same typed snapshot into the atomic compare-and-claim. */
export function checkCrmCollisionSnapshotFreshness(
  row: CrmCollisionSnapshot & { id: string },
  expectedSnapshotFingerprint: CrmCollisionReviewToken,
): { ok: true; snapshot: CrmCollisionSnapshot } | { ok: false; error: string } {
  const stale = { ok: false, error: "This collision's details changed since you loaded it — refresh and try again." } satisfies { ok: false; error: string };
  let snapshot: CrmCollisionSnapshot;
  try {
    snapshot = parseSnapshot(row);
  } catch {
    // No exception, validation detail, snapshot, or token may enter this bounded signal.
    log.warn("Invalid collision snapshot", { collisionId: row.id, code: "CRM_COLLISION_SNAPSHOT_INVALID" });
    return stale;
  }
  if (snapshotToken(snapshot) !== expectedSnapshotFingerprint) return stale;
  return { ok: true, snapshot };
}
