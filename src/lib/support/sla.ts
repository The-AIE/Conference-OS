/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export type SupportSlaStateInput = {
  status: string;
  createdAt: Date | string;
  firstResponseAt: Date | string | null | undefined;
  slaMinutes: number | null | undefined;
  now?: Date | string;
};

export type SupportSlaState =
  | {
      breached: false;
      reason:
        | 'status_not_open'
        | 'already_responded'
        | 'no_sla'
        | 'invalid_time'
        | 'within_sla';
      dueAt: Date | null;
    }
  | {
      breached: true;
      overdueMinutes: number;
      dueAt: Date;
    };

/**
 * Canonical first-response SLA clock. Alert-delivery/idempotency state is
 * intentionally absent: a delivered alert does not make a case unbreached.
 */
export function evaluateSupportSlaState(
  input: SupportSlaStateInput,
): SupportSlaState {
  if (input.status !== 'OPEN') {
    return { breached: false, reason: 'status_not_open', dueAt: null };
  }
  if (input.firstResponseAt != null) {
    return { breached: false, reason: 'already_responded', dueAt: null };
  }
  if (
    input.slaMinutes == null ||
    !Number.isFinite(input.slaMinutes) ||
    input.slaMinutes <= 0
  ) {
    return { breached: false, reason: 'no_sla', dueAt: null };
  }

  const createdAt = new Date(input.createdAt);
  const now = new Date(input.now ?? Date.now());
  if (Number.isNaN(createdAt.getTime()) || Number.isNaN(now.getTime())) {
    return { breached: false, reason: 'invalid_time', dueAt: null };
  }

  const dueAt = new Date(createdAt.getTime() + input.slaMinutes * 60_000);
  if (dueAt.getTime() > now.getTime()) {
    return { breached: false, reason: 'within_sla', dueAt };
  }

  return {
    breached: true,
    overdueMinutes: Math.floor((now.getTime() - dueAt.getTime()) / 60_000),
    dueAt,
  };
}
