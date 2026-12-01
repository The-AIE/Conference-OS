/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/** Client-safe wire marker; this predicate authenticates nothing. */
export const SECRETS_ENCRYPTION_PREFIX = 'enc:v1:';
export function isEncryptedSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(SECRETS_ENCRYPTION_PREFIX);
}
