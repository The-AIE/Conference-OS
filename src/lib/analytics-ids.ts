/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Strict formats for third-party analytics identifiers.
 *
 * The public event layout interpolates these values into inline
 * `next/script` bodies that run under the page CSP nonce, so anything but a
 * vendor-shaped identifier is refused at write time and again at render time.
 * Stripping quotes is not sufficient: a trailing backslash escapes the closing
 * quote of the surrounding JS string literal and lets the rest of the value
 * run as code.
 */

const GA_MEASUREMENT_ID = /^G-[A-Z0-9]{4,20}$/i;
const META_PIXEL_ID = /^[0-9]{6,20}$/;
const LINKEDIN_PARTNER_ID = /^[0-9]{4,20}$/;

function match(pattern: RegExp, value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return pattern.test(trimmed) ? trimmed : null;
}

/**
 * GA4 measurement id (`G-XXXXXXXXXX`), uppercased, or null when absent
 * or malformed. One canonical form so config, script-id dedupe, and
 * site/event equality all compare the same string.
 */
export function safeGaMeasurementId(value: string | null | undefined): string | null {
  const id = match(GA_MEASUREMENT_ID, value);
  return id ? id.toUpperCase() : null;
}

/** Numeric Meta pixel id or null when absent/malformed. */
export function safeMetaPixelId(value: string | null | undefined): string | null {
  return match(META_PIXEL_ID, value);
}

/** Numeric LinkedIn partner id or null when absent/malformed. */
export function safeLinkedinPartnerId(value: string | null | undefined): string | null {
  return match(LINKEDIN_PARTNER_ID, value);
}

export type AnalyticsIdField =
  | "gaMeasurementId"
  | "metaPixelId"
  | "linkedinPartnerId";

const VALIDATORS: Record<
  AnalyticsIdField,
  { validate: (value: string | null | undefined) => string | null; example: string }
> = {
  gaMeasurementId: { validate: safeGaMeasurementId, example: "G-XXXXXXXXXX" },
  metaPixelId: { validate: safeMetaPixelId, example: "123456789012345" },
  linkedinPartnerId: { validate: safeLinkedinPartnerId, example: "1234567" },
};

/**
 * Normalize an identifier for persistence. Empty input clears the field;
 * a malformed value throws so the caller surfaces the error instead of
 * storing something that will be silently dropped at render time.
 */
export function normalizeAnalyticsId(
  field: AnalyticsIdField,
  value: string | null | undefined
): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const { validate, example } = VALIDATORS[field];
  const safe = validate(trimmed);
  if (!safe) {
    throw new Error(`Invalid ${field}: expected a value like ${example}`);
  }
  return safe;
}
