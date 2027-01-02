/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  cfpCloseDateInputValue,
  cfpCloseInstantFromInput,
} from '@/lib/cfp-close-date';
import { resolveCfpEligibility } from '@/lib/cfp-eligibility';
import { formatCfpCloseDate, resolveCfpPublicCopy } from '@/lib/cfp-public-copy';

const NEW_YORK = 'America/New_York';

describe('CFP close date in the event timezone', () => {
  it('stores the picked day as the end of that day in the event timezone', () => {
    const close = cfpCloseInstantFromInput('2027-01-02', NEW_YORK);
    expect(close?.toISOString()).toBe('2027-01-03T04:59:59.999Z');
    // Summer: New York is UTC-4.
    expect(cfpCloseInstantFromInput('2027-07-15', NEW_YORK)?.toISOString())
      .toBe('2027-07-16T03:59:59.999Z');
    expect(cfpCloseInstantFromInput('2027-01-02', 'Asia/Tokyo')?.toISOString())
      .toBe('2027-01-02T14:59:59.999Z');
  });

  it('rejects malformed days and unknown zones instead of guessing', () => {
    expect(cfpCloseInstantFromInput('', NEW_YORK)).toBeNull();
    expect(cfpCloseInstantFromInput('2027-02-30', NEW_YORK)).toBeNull();
    expect(cfpCloseInstantFromInput('2027-01-03T04:59:59.000Z', NEW_YORK)).toBeNull();
    expect(cfpCloseInstantFromInput('2027-01-02', 'Not/AZone')).toBeNull();
  });

  it('round-trips the picked day back into the organizer date input', () => {
    const close = cfpCloseInstantFromInput('2027-01-02', NEW_YORK);
    expect(cfpCloseDateInputValue(close, NEW_YORK)).toBe('2027-01-02');
    expect(cfpCloseDateInputValue(close!.toISOString(), NEW_YORK)).toBe('2027-01-02');
    expect(cfpCloseDateInputValue(null, NEW_YORK)).toBe('');
  });

  it('shows the day the form really stops: a midnight-Eastern cutoff is the day before', () => {
    // Stored to mean "end of 1 January, Eastern". UTC formatting called this 2 January.
    const endOfJan1Eastern = new Date('2027-01-02T05:00:00.000Z');
    expect(formatCfpCloseDate(endOfJan1Eastern, NEW_YORK)).toBe('1 January 2027');
    expect(cfpCloseDateInputValue(endOfJan1Eastern, NEW_YORK)).toBe('2027-01-01');
  });

  it('public copy and the submission gate agree on the last day', () => {
    const close = cfpCloseInstantFromInput('2027-01-02', NEW_YORK)!;
    const base = { cfpOpen: true, cfpCloseDate: close, timezone: NEW_YORK };

    const lateEvening = new Date('2027-01-03T04:30:00.000Z'); // 11:30 PM Eastern, 2 January
    expect(resolveCfpEligibility({ ...base, now: lateEvening })).toEqual({ eligible: true, reason: 'open' });
    expect(resolveCfpPublicCopy({ ...base, now: lateEvening }).body)
      .toBe('The call for proposals is open. It closes on 2 January 2027.');

    const afterMidnight = new Date('2027-01-03T05:00:00.000Z'); // midnight Eastern, 3 January
    expect(resolveCfpEligibility({ ...base, now: afterMidnight })).toEqual({ eligible: false, reason: 'closed' });
    expect(resolveCfpPublicCopy({ ...base, now: afterMidnight }).body)
      .toBe('The call for proposals closed on 2 January 2027.');
  });

  it('keeps the UTC day for callers that pass no usable timezone', () => {
    const close = new Date('2027-02-01T00:00:00.000Z');
    expect(formatCfpCloseDate(close)).toBe('1 February 2027');
    expect(formatCfpCloseDate(close, null)).toBe('1 February 2027');
    expect(formatCfpCloseDate(close, 'Not/AZone')).toBe('1 February 2027');
  });
});
