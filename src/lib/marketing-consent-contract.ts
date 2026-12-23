/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Shared pure consent contract for browser tracking, middleware, and registration.
export const MARKETING_CONSENT_KEY = "__Host-cos_consent";
export const MARKETING_CONSENT_RESET_KEY = "__Host-cos_consent_reset";
export type MarketingConsent = "granted" | "denied";

export function parseMarketingConsent(
  raw: string | null | undefined,
): MarketingConsent | null {
  // Read the raw Cookie header/document.cookie: decoding or collapsing duplicates
  // can turn a non-choice into a grant. Whitespace after a value is not a grant.
  const entries = (raw ?? "").split(";").map((part) => part.trimStart())
    .filter((part) => part.split("=", 1)[0].trim() === MARKETING_CONSENT_KEY);
  if (entries.some((entry) => entry === `${MARKETING_CONSENT_KEY}=denied`)) return "denied";
  if (entries.length > 0 && entries.every((entry) => entry === `${MARKETING_CONSENT_KEY}=granted`)) return "granted";
  return null;
}

export function hasMarketingConsent(
  rawCookieHeader: string | null | undefined,
): boolean {
  return parseMarketingConsent(rawCookieHeader) === "granted";
}
