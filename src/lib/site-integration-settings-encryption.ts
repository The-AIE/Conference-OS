/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Server-only seal/open for SiteIntegrationSettings.webinarApiKey (#658).
 * Same AES-256-GCM wire format and dual-read/dual-write as OAuth tokens
 * and EventSponsor.contractUrl (`field-encryption` / #95).
 *
 * Never log an opened value. Never seal empty string (sealField already
 * passes null/'' through unsealed).
 */

import {
  FIELD_AAD,
  openField,
  sealField,
} from "@/lib/field-encryption";

/**
 * Seal a site-level webinar provider API key for persistence.
 * Dual-write: when SECRETS_ENCRYPTION_KEY is unset, sealField stores
 * plaintext (local/dev). null/'' pass through unsealed.
 */
export function sealSiteWebinarApiKey(
  value: string | null | undefined,
): string | null {
  return sealField(value, FIELD_AAD.SITE_WEBINAR_API_KEY);
}

/**
 * Open a stored SiteIntegrationSettings.webinarApiKey for application use.
 * Dual-read: enc:v1: blobs decrypt under SITE_WEBINAR_API_KEY; legacy
 * plaintext keys pass through unchanged.
 */
export function openSiteWebinarApiKey(
  stored: string | null | undefined,
): string | null {
  return openField(stored, FIELD_AAD.SITE_WEBINAR_API_KEY);
}

/**
 * Safe status for admin UI — never returns the live key.
 * last4 is the last 4 characters of the opened secret when present and
 * long enough; otherwise null. Prefer this over shipping the plaintext
 * to any client surface.
 */
export function webinarApiKeyStatus(
  stored: string | null | undefined,
): { configured: boolean; last4: string | null } {
  const opened = openSiteWebinarApiKey(stored);
  if (!opened || !opened.trim()) {
    return { configured: false, last4: null };
  }
  const trimmed = opened.trim();
  const last4 = trimmed.length >= 4 ? trimmed.slice(-4) : null;
  return { configured: true, last4 };
}
