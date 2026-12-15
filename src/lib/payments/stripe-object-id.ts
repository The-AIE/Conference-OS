/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
const prefixes = ["pi", "ch", "re", "evt", "dp", "in"] as const;
export type StripeObjectIdPrefix = (typeof prefixes)[number];

/** Parse an unexpanded or expanded identifier for the expected Stripe object kind. */
export function stripeObjectId(value: unknown, prefix: StripeObjectIdPrefix): string | null {
  if (!prefixes.includes(prefix)) return null;
  const id = typeof value === "string" ? value :
    value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.hasOwn(value, "id") && "id" in value ? value.id : null;
  if (typeof id !== "string" || !id.startsWith(`${prefix}_`)) return null;
  const suffix = id.slice(prefix.length + 1);
  return suffix.length >= 1 && suffix.length <= 200 && !/[^a-zA-Z0-9_]/.test(suffix)
    ? id : null;
}
