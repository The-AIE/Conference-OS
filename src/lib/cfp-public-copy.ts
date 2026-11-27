/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { resolveCfpEligibility } from '@/lib/cfp-eligibility';
import { normalizeOptionalDate } from '@/lib/optional-date';

/**
 * Public CFP page copy (#1367, #2079).
 *
 * Event.cfpOpen is a flag, not a tense. A closed flag with a future
 * close date means the call has not opened yet — never that it already
 * closed. An open flag does not override an expired deadline, a terminal
 * status, or an event that has already ended: those share
 * resolveCfpEligibility.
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
  /** Omitted status / end date stay eligible-neutral (#2079). */
  status?: string | null;
  endDate?: Date | string | null;
}): CfpPublicCopy {
  const closeDate = normalizeOptionalDate(input.cfpCloseDate);
  const closeLabel = closeDate ? formatCfpCloseDate(closeDate) : null;
  const eligibility = resolveCfpEligibility({
    cfpOpen: input.cfpOpen,
    cfpCloseDate: closeDate,
    status: input.status,
    endDate: input.endDate,
    now: input.now,
  });

  if (eligibility.reason === 'open') {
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

  if (eligibility.reason === 'not-open') {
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

  return {
    state: 'closed',
    tense: 'past',
    heading: 'CFP Closed',
    body:
      eligibility.reason === 'closed' && closeLabel
        ? `The call for proposals closed on ${closeLabel}.`
        : 'The call for proposals is closed.',
    showInterestList: false,
  };
}

export type CfpInvitationCopy = {
  heading: string;
  body: string;
  lineup: string;
  primaryCta: { label: string; href: string };
  secondaryCta: { label: string; href: string };
};

/**
 * Speakers-page invitation (#2079). Both phrases use one reference instant,
 * lastAccepted = `cfpCloseDate - 1ms`, in the event timezone. "through
 * {month year}" is that instant's calendar month. Selections begin the next
 * civil day after that instant's civil day ("the first of the year" when
 * that day is 1 January). Neither phrase hardcodes a tenant or a year.
 */
export function buildCfpInvitationCopy(input: {
  eventName: string;
  eventSlug: string;
  cfpCloseDate?: Date | string | null;
  startDate?: Date | string | null;
  timezone?: string | null;
}): CfpInvitationCopy {
  const timeZone = safeTimeZone(input.timezone);
  const closeDate = normalizeOptionalDate(input.cfpCloseDate);
  const startDate = normalizeOptionalDate(input.startDate);
  const year = startDate
    ? new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' }).format(startDate)
    : null;
  const collecting = closeDate
    ? `We're collecting speaker submissions through ${throughMonthYear(closeDate, timeZone)}.`
    : "We're collecting speaker submissions now.";
  const selections = closeDate
    ? ` We'll start making selections after ${selectionsAfterLabel(closeDate, timeZone)}.`
    : '';

  return {
    heading: 'Call for proposals is open',
    body: `We want the best and brightest speakers for ${input.eventName}. ${collecting}${selections} We expect a large number of submissions this year, so please be patient.`,
    lineup: year
      ? `The ${year} speaker lineup will be announced after selections.`
      : 'The speaker lineup will be announced after selections.',
    primaryCta: {
      label: 'Submit a talk',
      href: `/events/${input.eventSlug}/cfp`,
    },
    secondaryCta: {
      label: 'Create or manage your profile',
      href: '/profile',
    },
  };
}

function safeTimeZone(timeZone: string | null | undefined): string {
  const candidate = timeZone?.trim() ? timeZone : 'America/New_York';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    return 'UTC';
  }
}

function zonedYmd(
  date: Date,
  timeZone: string,
): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day') };
}

/** Last instant still accepted: the millisecond before the stored close. */
function lastAcceptedInstant(closeDate: Date): Date {
  return new Date(closeDate.getTime() - 1);
}

/** Calendar month of the last accepted millisecond, in the event timezone. */
function throughMonthYear(closeDate: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone,
  }).format(lastAcceptedInstant(closeDate));
}

/** Next civil day after lastAccepted. 1 January → "the first of the year". */
function selectionsAfterLabel(closeDate: Date, timeZone: string): string {
  const { year, month, day } = zonedYmd(lastAcceptedInstant(closeDate), timeZone);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  if (next.getUTCMonth() === 0 && next.getUTCDate() === 1) {
    return 'the first of the year';
  }
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(next);
}

/** True when any of the public strings uses past-tense "closed". */
export function cfpCopyUsesPastTense(copy: CfpPublicCopy): boolean {
  return PAST_TENSE.test(`${copy.heading} ${copy.body}`);
}
