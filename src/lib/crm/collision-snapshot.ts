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

// The schema is the field authority: its inferred keys exhaustively constrain both projections.
// Check exact keys separately from Prisma so extra Prisma fields cannot escape fingerprinting.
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

export const CRM_COLLISION_SNAPSHOT_SELECT = {
  incomingEmail: true,
  incomingFirstName: true,
  incomingLastName: true,
  incomingCompanyName: true,
  incomingJobTitle: true,
  incomingPhone: true,
  incomingEventId: true,
  incomingTags: true,
  incomingRoleHints: true,
  existingFirstName: true,
  existingLastName: true,
  source: true,
  sourceLabel: true,
} satisfies { [Field in keyof CrmCollisionSnapshot]: true } satisfies Prisma.CrmContactCollisionSelect;

function parseSnapshot(input: unknown): CrmCollisionSnapshot {
  const parsed = snapshotSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid collision snapshot — refresh and try again.");
  return parsed.data;
}

const SNAPSHOT_VERSION = "v2";
const reviewTokenSchema = z.string().regex(/^(?:v[0-9]+:)?[a-f0-9]{64}$/).brand<"CrmCollisionReviewToken">();

/** The action boundary owns token validation, after authorization and before collision reads. */
export function validateCrmCollisionReviewToken(input: unknown):
  | { ok: true; fingerprint: z.infer<typeof reviewTokenSchema> }
  | { ok: false; error: string } {
  if (input == null || (typeof input === "string" && !input.trim())) {
    return { ok: false, error: "Missing snapshot fingerprint — refresh and try again." };
  }
  const parsed = reviewTokenSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid snapshot fingerprint — refresh and try again." };
  // Unversioned tokens and v1 belong to the old review protocol. No compatibility path.
  const version = /^(v[0-9]+):/.exec(parsed.data)?.[1];
  if (!version || version === "v1") {
    return { ok: false, error: "This review token is old — reload the collision queue and try again." };
  }
  if (version !== SNAPSHOT_VERSION) {
    return { ok: false, error: "This review token version is unsupported — reload the collision queue and try again." };
  }
  return { ok: true, fingerprint: parsed.data };
}

function snapshotToken(snapshot: CrmCollisionSnapshot): string {
  // Schema order canonicalizes keys; JSON preserves null and ordered list multiplicity.
  return `${SNAPSHOT_VERSION}:${createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")}`;
}

export function crmCollisionSnapshotFingerprint(input: unknown): string {
  return snapshotToken(parseSnapshot(input));
}

// Every schema field must have an explicit exact predicate. Unsupported future field types
// (including JSON objects) become never and require a deliberate contract change.
type ExactSnapshotWhere = {
  [Field in keyof CrmCollisionSnapshot]: CrmCollisionSnapshot[Field] extends string | null
    ? CrmCollisionSnapshot[Field]
    : CrmCollisionSnapshot[Field] extends string[] ? { equals: CrmCollisionSnapshot[Field] } : never;
};

export function crmCollisionSnapshotWhere(snapshot: CrmCollisionSnapshot) {
  return {
    incomingEmail: snapshot.incomingEmail,
    incomingFirstName: snapshot.incomingFirstName,
    incomingLastName: snapshot.incomingLastName,
    incomingCompanyName: snapshot.incomingCompanyName,
    incomingJobTitle: snapshot.incomingJobTitle,
    incomingPhone: snapshot.incomingPhone,
    incomingEventId: snapshot.incomingEventId,
    incomingTags: { equals: snapshot.incomingTags },
    incomingRoleHints: { equals: snapshot.incomingRoleHints },
    existingFirstName: snapshot.existingFirstName,
    existingLastName: snapshot.existingLastName,
    source: snapshot.source,
    sourceLabel: snapshot.sourceLabel,
  } satisfies ExactSnapshotWhere satisfies Prisma.CrmContactCollisionWhereInput;
}

/** Validate once; carry the same typed snapshot into the atomic compare-and-claim. */
export function checkCrmCollisionSnapshotFreshness(
  row: CrmCollisionSnapshot & { id: string },
  expectedSnapshotFingerprint: string,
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
