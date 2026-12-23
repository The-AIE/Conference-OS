/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomBytes } from 'node:crypto';

/**
 * Protect public invoice and group-order URLs with 32 cryptographically random bytes, yielding 64
 * hex characters and 256 bits of entropy. These tokens gate billing and personal data, so
 * timestamp/counter-based cuid values are unsuitable.
 */
const ACCESS_TOKEN_BYTES = 32;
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
