/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

export function normalizeSubjectEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidSubjectEmail(email: string): boolean {
  const normalized = normalizeSubjectEmail(email);
  // Practical DSAR gate — not a full RFC parser.
  return Buffer.byteLength(normalized, 'utf8') <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}
