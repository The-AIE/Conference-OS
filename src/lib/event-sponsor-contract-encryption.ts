/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

/**
 * Server-only seal/open for EventSponsor.contractUrl (#95 / I-14).
 * Same AES-256-GCM wire format and dual-read/dual-write as OAuth tokens
 * and sensitive registration answers (`field-encryption` / #1087).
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
