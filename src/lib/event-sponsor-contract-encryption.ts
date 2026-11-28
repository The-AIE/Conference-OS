/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";

/**
 * Seal and open sponsor contract URLs using field-encryption's AES-256-GCM format and
 * dual-read/dual-write behavior.
 */

import {
  FIELD_AAD,
  openField,
  sealField,
} from "@/lib/field-encryption";

/**
 * Seal a sponsor contract document URL for persistence.
 * Dual-write: when SECRETS_ENCRYPTION_KEY is unset, sealField stores
 * plaintext (local/dev). null/'' pass through unsealed.
 */
export function sealEventSponsorContractUrl(
  value: string | null | undefined
): string | null {
  return sealField(value, FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL);
}

/**
 * Open a stored EventSponsor.contractUrl for application use. Dual-read:
 * enc:v1: blobs decrypt under EVENT_SPONSOR_CONTRACT_URL; legacy plaintext
 * URLs pass through unchanged.
 */
export function openEventSponsorContractUrl(
  stored: string | null | undefined
): string | null {
  return openField(stored, FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL);
}

/**
 * Open contractUrl on an EventSponsor-shaped row (and leave other fields).
 * Use at every read choke-point that surfaces the live URL to organizers.
 */
export function withOpenedEventSponsorContractUrl<
  T extends { contractUrl?: string | null },
>(row: T): T {
  if (!("contractUrl" in row)) return row;
  return {
    ...row,
    contractUrl: openEventSponsorContractUrl(row.contractUrl),
  };
}
