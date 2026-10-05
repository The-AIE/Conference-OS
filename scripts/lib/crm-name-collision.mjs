/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Bare-Node copy of src/lib/crm/local-core.ts `crmNameCollision`.
 * Keep the two implementations in lockstep — tests/unit/crm-name-collision-parity.test.ts
 * asserts they agree on the same input matrix.
 *
 * @param {{ firstName?: string | null, lastName?: string | null }} existing
 * @param {{ firstName?: string | null, lastName?: string | null }} incoming
 * @returns {boolean}
 */
export function crmNameCollision(existing, incoming) {
  const eFirst = (existing.firstName ?? "").trim().toLowerCase();
  const eLast = (existing.lastName ?? "").trim().toLowerCase();
  const iFirst = (incoming.firstName ?? "").trim().toLowerCase();
  const iLast = (incoming.lastName ?? "").trim().toLowerCase();
  if (!iFirst && !iLast) {
    return Boolean(eLast);
  }
  if (eLast && iLast) {
    if (eLast !== iLast) return true;
    if (eFirst && iFirst && eFirst !== iFirst) return true;
  }
  return false;
}

/**
 * @param {{ source: string, subjectKind: string, subjectId: string }} input
 * @returns {string}
 */
export function crmCollisionSourceFingerprint(input) {
  return `${input.source}:${input.subjectKind}:${input.subjectId}`;
}
