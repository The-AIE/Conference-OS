/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { randomBytes } from 'node:crypto';

/**
 * Public URL secrets for TicketInvoice.accessToken and GroupOrder.accessToken.
 *
 * These gate PII/billing data; do not use cuid() (timestamp + counter, not a
 * secret). Matches PromoterReport.token generation (#507).
 *
 * 32 bytes → 64 hex chars → 256 bits of entropy.
 */
export const ACCESS_TOKEN_BYTES = 32;
export const ACCESS_TOKEN_HEX_LENGTH = ACCESS_TOKEN_BYTES * 2;

const HEX_TOKEN = new RegExp(`^[0-9a-f]{${ACCESS_TOKEN_HEX_LENGTH}}$`);

/** Cryptographically random hex secret for invoice/group public URLs. */
export function generateAccessToken(): string {
  return randomBytes(ACCESS_TOKEN_BYTES).toString('hex');
}

/** True when token matches the crypto-random hex shape (not cuid). */
export function isCryptoAccessTokenShape(token: string): boolean {
  return HEX_TOKEN.test(token);
}
