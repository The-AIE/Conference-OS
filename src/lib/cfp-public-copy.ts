/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizeOptionalDate } from '@/lib/optional-date';

/**
 * Public CFP page copy (#1367).
 *
 * Event.cfpOpen is a flag, not a tense. A closed flag with a future
 * close date means the call has not opened yet — never that it already
 * closed.
 *
 * `now` is injected. Instant comparison against cfpCloseDate (no
 * calendar-day shift). Format the close date in UTC so a date-only
 * midnight-UTC value does not render as the previous local day.
 */

/**
 * Event has no cfpOpenDate column, so the "check back in October" nudge is
 * copy, not data. It is deliberately an invitation rather than a commitment:
 * we are not promising the call opens that month, only telling an interested
 * speaker when it is worth looking again.
 *
 * Because nothing in the data can retire it, it retires itself. Once the
 * window has passed the clause is dropped rather than left telling visitors
 * to check back in a month that is behind them. CFP_NUDGE_EXPIRES_AT is the
 * instant it stops rendering, and a reminder test fails once real time passes
 * that mark so someone revisits the copy instead of discovering it stale on
 * the live site.
 */
const CFP_OPEN_MONTH_NUDGE = 'check back in October';
export const CFP_NUDGE_EXPIRES_AT = new Date('2026-11-01T00:00:00Z');

export type CfpPublicState = 'not-open-yet' | 'open' | 'closed';
export type CfpPublicTense = 'future' | 'present' | 'past';

export type CfpPublicCopy = {
  state: CfpPublicState;
  tense: CfpPublicTense;
  heading: string;
  body: string;
  /** Speaker-interest CTA — only before the CFP has opened. */
  showInterestList: boolean;
};

const PAST_TENSE = /\bclosed\b/i;

export function formatCfpCloseDate(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export function resolveCfpPublicCopy(input: {
  cfpOpen: boolean;
  cfpCloseDate: Date | string | null | undefined;
  now: Date;
}): CfpPublicCopy {
  const closeDate = normalizeOptionalDate(input.cfpCloseDate);
  const closeIsPast =
    closeDate != null && input.now.getTime() > closeDate.getTime();
  const closeLabel = closeDate ? formatCfpCloseDate(closeDate) : null;

  if (input.cfpOpen === true) {
    return {
      state: 'open',
      tense: 'present',
      heading: 'CFP Open',
      body: closeLabel
        ? `The call for proposals is open. It closes on ${closeLabel}.`
        : 'The call for proposals is open.',
      showInterestList: false,
    };
  }

  if (closeIsPast && closeLabel) {
    return {
      state: 'closed',
      tense: 'past',
      heading: 'CFP Closed',
      body: `The call for proposals closed on ${closeLabel}.`,
      showInterestList: false,
    };
  }

  const nudgeStillCurrent = input.now.getTime() < CFP_NUDGE_EXPIRES_AT.getTime();

  return {
    state: 'not-open-yet',
    tense: 'future',
    heading: 'CFP Opens Soon',
    body: nudgeStillCurrent
      ? `The call for proposals hasn't opened yet — ${CFP_OPEN_MONTH_NUDGE}.`
      : "The call for proposals hasn't opened yet.",
    showInterestList: true,
  };
}

/** True when any of the public strings uses past-tense "closed". */
export function cfpCopyUsesPastTense(copy: CfpPublicCopy): boolean {
  return PAST_TENSE.test(`${copy.heading} ${copy.body}`);
}
