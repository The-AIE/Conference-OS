/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { createLogger } from "@/lib/logger";
import { crmCollisionSnapshotFingerprint, type CrmCollisionSnapshot } from "./collision-snapshot";

const log = createLogger("crm-collision-review-row");

export type CrmCollisionReviewRow = {
  id: string;
  status: string;
  source: string;
  sourceLabel: string | null;
  incomingEmail: string;
  incomingFirstName: string | null;
  incomingLastName: string | null;
  incomingCompanyName: string | null;
  incomingJobTitle: string | null;
  /** Show the incoming phone in the modal because acceptance applies it to the contact. */
  incomingPhone: string | null;
  incomingTags: string[];
  incomingRoleHints: string[];
  existingFirstName: string | null;
  existingLastName: string | null;
  createdAt: string;
  /**
   * Return this fingerprint unchanged on same-person, different-person, or skip decisions for the
   * server freshness check, including the stored incoming event used by acceptance.
   */
  snapshotFingerprint: string;
};

/** Explicit browser allowlist: never spread a database row or the private snapshot here. */
export function crmCollisionReviewRow(
  row: CrmCollisionSnapshot & { id: string; status: string; createdAt: Date },
): CrmCollisionReviewRow | null {
  let snapshotFingerprint: string;
  try {
    snapshotFingerprint = crmCollisionSnapshotFingerprint(row);
  } catch {
    // A malformed stored snapshot must not hide valid rows or reach the browser.
    log.warn("Invalid collision snapshot", { collisionId: row.id, code: "CRM_COLLISION_SNAPSHOT_INVALID" });
    return null;
  }
  return {
    id: row.id,
    status: row.status,
    source: row.source,
    sourceLabel: row.sourceLabel,
    incomingEmail: row.incomingEmail,
    incomingFirstName: row.incomingFirstName,
    incomingLastName: row.incomingLastName,
    incomingCompanyName: row.incomingCompanyName,
    incomingJobTitle: row.incomingJobTitle,
    incomingPhone: row.incomingPhone,
    incomingTags: row.incomingTags,
    incomingRoleHints: row.incomingRoleHints,
    existingFirstName: row.existingFirstName,
    existingLastName: row.existingLastName,
    createdAt: row.createdAt.toISOString(),
    snapshotFingerprint,
  };
}
