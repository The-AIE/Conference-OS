/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { cfpLastAcceptedInstant } from '@/lib/cfp-close-date';
import { resolveCfpEligibility } from '@/lib/cfp-eligibility';
import { normalizeOptionalDate } from '@/lib/optional-date';

/**
 * Derive CFP tense from shared eligibility rather than treating cfpOpen as a date: a closed flag
 * before its future deadline means not yet open, while deadlines and terminal events override an
 * open flag. Compare injected instants directly. Given the event timezone, the close date shown is
 * the event-local day of the last accepted instant, so the page names the last day the form takes
 * proposals. Callers that pass no timezone keep the earlier UTC day of the stored instant.
 */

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

export function formatCfpCloseDate(date: Date, timeZone?: string | null): string {
  const zone = timeZone?.trim() ? validTimeZoneOrNull(timeZone) : null;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: zone ?? 'UTC',
  }).format(zone ? cfpLastAcceptedInstant(date) : date);
}

function validTimeZoneOrNull(timeZone: string): string | null {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return timeZone;
  } catch {
    return null;
  }
}

export type ResolveCfpPublicCopyInput = {
  cfpOpen: boolean;
  cfpCloseDate: Date | string | null | undefined;
  now: Date;
  /** Treat omitted status and end date as neutral when resolving eligibility. */
  status?: string | null;
  endDate?: Date | string | null;
  /** Event IANA timezone; the close date is shown as a day in this zone. */
  timezone?: string | null;
};

export type CfpPublicPresentation =
  | { featureOff: true }
  | { featureOff: false; copy: CfpPublicCopy };

export function resolveCfpPublicPresentation(
  input: { showCfp: boolean } & ResolveCfpPublicCopyInput,
): CfpPublicPresentation {
  return input.showCfp
    ? { featureOff: false, copy: resolveCfpPublicCopy(input) }
    : { featureOff: true };
}

/** Internal rewrite destinations also cover custom-domain visits. */
export function cfpPublicRevalidationPaths(slug: string): string[] {
  const root = `/events/${slug}`;
  return [root, `${root}/cfp`, `${root}/speak`, `${root}/speakers`];
}

export function resolveCfpPublicCopy(input: ResolveCfpPublicCopyInput): CfpPublicCopy {
  const closeDate = normalizeOptionalDate(input.cfpCloseDate);
  const closeLabel = closeDate ? formatCfpCloseDate(closeDate, input.timezone) : null;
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
    return {
      state: 'not-open-yet',
      tense: 'future',
      heading: 'CFP Opens Soon',
      body: "The call for proposals hasn't opened yet.",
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
 * Build both invitation phrases from cfpCloseDate minus one millisecond in the event timezone. Use
 * that civil month for the through-date and the next civil day for selections, without hardcoding a
 * year or tenant.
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
  const collecting = closeDate
    ? `We're collecting speaker submissions through ${throughMonthYear(closeDate, timeZone)}.`
    : "We're collecting speaker submissions now.";
  const selections = closeDate
    ? ` We'll start making selections after ${selectionsAfterLabel(closeDate, timeZone)}.`
    : '';

  return {
    heading: 'Call for proposals is open',
    body: `We want the best and brightest speakers for ${input.eventName}. ${collecting}${selections} We expect a large number of submissions this year, so please be patient.`,
    lineup: buildSpeakerLineupCopy(input),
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

/** Existing pending-roster prose, independent of an open-CFP invitation. */
export function buildSpeakerLineupCopy(input: {
  startDate?: Date | string | null;
  timezone?: string | null;
}): string {
  const startDate = normalizeOptionalDate(input.startDate);
  const year = startDate
    ? new Intl.DateTimeFormat('en-US', { timeZone: safeTimeZone(input.timezone), year: 'numeric' }).format(startDate)
    : null;
  return year
    ? `The ${year} speaker lineup will be announced after selections.`
    : 'The speaker lineup will be announced after selections.';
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

/** Calendar month of the last accepted millisecond, in the event timezone. */
function throughMonthYear(closeDate: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone,
  }).format(cfpLastAcceptedInstant(closeDate));
}

/** Next civil day after lastAccepted. 1 January → "the first of the year". */
function selectionsAfterLabel(closeDate: Date, timeZone: string): string {
  const { year, month, day } = zonedYmd(cfpLastAcceptedInstant(closeDate), timeZone);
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
