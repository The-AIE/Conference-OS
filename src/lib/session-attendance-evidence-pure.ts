/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #520 (no DB / server-only). Shared by unit tests and the
 * server module.
 */

export function isActiveEvidence(
  row: { id: string },
  all: { id: string; supersededId: string | null }[]
): boolean {
  return !all.some((other) => other.supersededId === row.id);
}

export function virtualEvidenceClientEventId(
  virtualRegistrationId: string,
  kind: 'VIRTUAL_JOIN' | 'VIRTUAL_LEAVE' | 'CHECKPOINT'
): string {
  return `virtual:${virtualRegistrationId}:${kind.toLowerCase()}`;
}

export const MAX_CLIENT_EVENT_ID_LENGTH = 512;
export const MAX_OFFLINE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function validateOccurredAt(
  occurredAt: Date,
  now = new Date()
): { ok: true } | { ok: false; message: string } {
  if (Number.isNaN(occurredAt.getTime())) {
    return { ok: false, message: 'occurredAt must be a valid timestamp' };
  }
  const t = occurredAt.getTime();
  if (t < now.getTime() - MAX_OFFLINE_AGE_MS) {
    return {
      ok: false,
      message: 'occurredAt is older than the offline retention window (7 days)',
    };
  }
  if (t > now.getTime() + MAX_CLOCK_SKEW_MS) {
    return {
      ok: false,
      message: 'occurredAt is more than 5 minutes in the future',
    };
  }
  return { ok: true };
}
