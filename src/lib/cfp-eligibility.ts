/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { normalizeOptionalDate } from '@/lib/optional-date';

/**
 * Share one CFP eligibility rule across public copy and submission, using injected time and exact
 * close/end instants without calendar-day shifts. Terminal event status wins over deadlines, while
 * absent status or end dates remain neutral for older callers.
 */
export type CfpEligibilityReason =
  | 'open'
  | 'not-open'
  | 'closed'
  | 'event-ended'
  | 'event-cancelled'
  | 'event-completed';

export type CfpEligibility =
  | { eligible: true; reason: 'open' }
  | {
      eligible: false;
      reason: Exclude<CfpEligibilityReason, 'open'>;
    };

export function resolveCfpEligibility(input: {
  cfpOpen: boolean;
  cfpCloseDate?: Date | string | null;
  status?: string | null;
  endDate?: Date | string | null;
  now: Date;
}): CfpEligibility {
  const closeDate = normalizeOptionalDate(input.cfpCloseDate);
  const endDate = normalizeOptionalDate(input.endDate);

  if (input.status === 'CANCELLED') {
    return { eligible: false, reason: 'event-cancelled' };
  }
  if (input.status === 'COMPLETED') {
    return { eligible: false, reason: 'event-completed' };
  }
  if (endDate != null && input.now.getTime() > endDate.getTime()) {
    return { eligible: false, reason: 'event-ended' };
  }
  if (closeDate != null && input.now.getTime() > closeDate.getTime()) {
    return { eligible: false, reason: 'closed' };
  }
  if (input.cfpOpen !== true) {
    return { eligible: false, reason: 'not-open' };
  }
  return { eligible: true, reason: 'open' };
}

/** Caller-facing rejection for a new submission. Replays never reach this. */
export function cfpIneligibleMessage(
  reason: Exclude<CfpEligibilityReason, 'open'>,
): string {
  switch (reason) {
    case 'not-open':
      return 'CFP is not currently open for this event';
    case 'closed':
      return 'CFP submission deadline has passed';
    case 'event-ended':
      return 'This event has ended';
    case 'event-cancelled':
      return 'This event has been cancelled';
    case 'event-completed':
      return 'This event is completed';
  }
}
