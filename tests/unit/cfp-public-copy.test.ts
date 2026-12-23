/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCfpEligibility } from '@/lib/cfp-eligibility';
import {
  buildCfpInvitationCopy,
  cfpCopyUsesPastTense,
  formatCfpCloseDate,
  resolveCfpPublicCopy,
} from '@/lib/cfp-public-copy';

const NOW = new Date('2026-08-16T12:00:00.000Z');
const FUTURE_CLOSE = new Date('2027-02-01T00:00:00.000Z');
const PAST_CLOSE = new Date('2025-02-01T00:00:00.000Z');

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  loadPastTalkExamples: vi.fn(),
  getUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/db', () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));

vi.mock('@/lib/cfp-past-talks', () => ({
  loadPastTalkExamples: mocks.loadPastTalkExamples,
}));

vi.mock('@/lib/test-mode-server', () => ({
  getCurrentUserOrTestIdentity: mocks.getUser,
}));

vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

// Client form imports the server action; stub it so static render can load.
vi.mock('../../src/app/(public)/events/[eventSlug]/cfp/actions', () => ({
  submitCfpProposal: vi.fn(),
}));

import CfpPage from '../../src/app/(public)/events/[eventSlug]/cfp/page';
import EventSpeakersPage from '../../src/app/(public)/events/[eventSlug]/speakers/page';

describe('resolveCfpPublicCopy (#1367)', () => {
  it.each([
    new Date('2026-10-31T23:59:59.999Z'),
    new Date('2026-11-01T00:00:00.000Z'),
    new Date('2027-01-01T00:00:00.000Z'),
  ])('uses permanent not-open-yet copy at %s', (now) => {
    expect(
      resolveCfpPublicCopy({
        cfpOpen: false,
        cfpCloseDate: FUTURE_CLOSE,
        now,
      }).body,
    ).toBe("The call for proposals hasn't opened yet.");
  });

  it('closed with a future close date is not-open-yet (future tense)', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: false,
      cfpCloseDate: FUTURE_CLOSE,
      now: NOW,
    });
    expect(copy.state).toBe('not-open-yet');
    expect(copy.tense).toBe('future');
    expect(copy.heading).toBe('CFP Opens Soon');
    expect(copy.body).toBe("The call for proposals hasn't opened yet.");
    expect(copy.showInterestList).toBe(true);
    expect(cfpCopyUsesPastTense(copy)).toBe(false);
    expect(`${copy.heading} ${copy.body}`).not.toMatch(/closed/i);
  });

  it('closed with a past close date is closed (past tense)', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: false,
      cfpCloseDate: PAST_CLOSE,
      now: NOW,
    });
    expect(copy.state).toBe('closed');
    expect(copy.tense).toBe('past');
    expect(copy.heading).toBe('CFP Closed');
    expect(copy.body).toBe(
      'The call for proposals closed on 1 February 2025.'
    );
    expect(copy.showInterestList).toBe(false);
  });

  it('closed with a null close date is not-open-yet (future tense)', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: false,
      cfpCloseDate: null,
      now: NOW,
    });
    expect(copy.state).toBe('not-open-yet');
    expect(copy.tense).toBe('future');
    expect(copy.heading).toBe('CFP Opens Soon');
    expect(copy.body).toBe("The call for proposals hasn't opened yet.");
    expect(copy.showInterestList).toBe(true);
    expect(cfpCopyUsesPastTense(copy)).toBe(false);
  });

  it('open CFP uses present tense and names the future close date', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: true,
      cfpCloseDate: FUTURE_CLOSE,
      now: NOW,
    });
    expect(copy.state).toBe('open');
    expect(copy.tense).toBe('present');
    expect(copy.heading).toBe('CFP Open');
    expect(copy.body).toBe(
      'The call for proposals is open. It closes on 1 February 2027.'
    );
    expect(copy.showInterestList).toBe(false);
    expect(cfpCopyUsesPastTense(copy)).toBe(false);
  });

  it('open CFP with no close date omits the closes-on clause', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: true,
      cfpCloseDate: null,
      now: NOW,
    });
    expect(copy.state).toBe('open');
    expect(copy.body).toBe('The call for proposals is open.');
    expect(copy.body).not.toMatch(/It closes on/);
  });

  it('does not emit past-tense copy while the close date is still in the future', () => {
    for (const cfpOpen of [false, true]) {
      const copy = resolveCfpPublicCopy({
        cfpOpen,
        cfpCloseDate: FUTURE_CLOSE,
        now: NOW,
      });
      expect(cfpCopyUsesPastTense(copy)).toBe(false);
      expect(copy.tense).not.toBe('past');
      expect(copy.state).not.toBe('closed');
    }
  });

  it('compares the close date as an instant, not a local calendar day', () => {
    const close = new Date('2027-02-01T00:00:00.000Z');
    const stillOpen = resolveCfpPublicCopy({
      cfpOpen: false,
      cfpCloseDate: close,
      now: new Date('2027-01-31T23:00:00.000Z'),
    });
    expect(stillOpen.state).toBe('not-open-yet');
    expect(stillOpen.tense).toBe('future');

    const justClosed = resolveCfpPublicCopy({
      cfpOpen: false,
      cfpCloseDate: close,
      now: new Date('2027-02-01T00:00:01.000Z'),
    });
    expect(justClosed.state).toBe('closed');
    expect(justClosed.tense).toBe('past');
    expect(justClosed.body).toBe(
      'The call for proposals closed on 1 February 2027.'
    );
  });
});

describe('resolveCfpPublicCopy eligibility preservation (#278)', () => {
  const futureEnd = new Date('2027-06-01T00:00:00.000Z');
  const notOpenCopy = {
    state: 'not-open-yet',
    tense: 'future',
    heading: 'CFP Opens Soon',
    body: "The call for proposals hasn't opened yet.",
    showInterestList: true,
  };
  const openCopy = {
    state: 'open',
    tense: 'present',
    heading: 'CFP Open',
    body: 'The call for proposals is open. It closes on 1 February 2027.',
    showInterestList: false,
  };
  const closedWithDateCopy = {
    state: 'closed',
    tense: 'past',
    heading: 'CFP Closed',
    body: 'The call for proposals closed on 1 February 2025.',
    showInterestList: false,
  };
  const closedWithoutDateCopy = {
    state: 'closed',
    tense: 'past',
    heading: 'CFP Closed',
    body: 'The call for proposals is closed.',
    showInterestList: false,
  };

  it.each([
    {
      name: 'null close date',
      input: { cfpOpen: false, cfpCloseDate: null, now: NOW },
      eligibility: { eligible: false, reason: 'not-open' },
      copy: notOpenCopy,
    },
    {
      name: 'undefined close date',
      input: { cfpOpen: false, cfpCloseDate: undefined, now: NOW },
      eligibility: { eligible: false, reason: 'not-open' },
      copy: notOpenCopy,
    },
    {
      name: 'invalid close date',
      input: { cfpOpen: false, cfpCloseDate: 'not-a-date', now: NOW },
      eligibility: { eligible: false, reason: 'not-open' },
      copy: notOpenCopy,
    },
    {
      name: 'past close date',
      input: { cfpOpen: false, cfpCloseDate: PAST_CLOSE, now: NOW },
      eligibility: { eligible: false, reason: 'closed' },
      copy: closedWithDateCopy,
    },
    {
      name: 'missing status',
      input: {
        cfpOpen: true,
        cfpCloseDate: FUTURE_CLOSE,
        endDate: futureEnd,
        now: NOW,
      },
      eligibility: { eligible: true, reason: 'open' },
      copy: openCopy,
    },
    {
      name: 'missing end date',
      input: {
        cfpOpen: true,
        cfpCloseDate: FUTURE_CLOSE,
        status: 'PUBLISHED',
        now: NOW,
      },
      eligibility: { eligible: true, reason: 'open' },
      copy: openCopy,
    },
    {
      name: 'ended event',
      input: {
        cfpOpen: true,
        cfpCloseDate: FUTURE_CLOSE,
        status: 'PUBLISHED',
        endDate: new Date('2026-01-01T00:00:00.000Z'),
        now: NOW,
      },
      eligibility: { eligible: false, reason: 'event-ended' },
      copy: closedWithoutDateCopy,
    },
    {
      name: 'cancelled event',
      input: {
        cfpOpen: true,
        cfpCloseDate: FUTURE_CLOSE,
        status: 'CANCELLED',
        endDate: futureEnd,
        now: NOW,
      },
      eligibility: { eligible: false, reason: 'event-cancelled' },
      copy: closedWithoutDateCopy,
    },
    {
      name: 'open flag after close',
      input: {
        cfpOpen: true,
        cfpCloseDate: PAST_CLOSE,
        status: 'PUBLISHED',
        endDate: futureEnd,
        now: NOW,
      },
      eligibility: { eligible: false, reason: 'closed' },
      copy: closedWithDateCopy,
    },
  ])('preserves eligibility and every copy field for $name', ({ input, eligibility, copy }) => {
    expect(resolveCfpEligibility(input)).toEqual(eligibility);
    expect(resolveCfpPublicCopy(input)).toEqual(copy);
  });
});

describe('formatCfpCloseDate (#1367)', () => {
  it('formats day-month-year with no comma (issue copy table)', () => {
    expect(formatCfpCloseDate(FUTURE_CLOSE)).toBe('1 February 2027');
    expect(formatCfpCloseDate(PAST_CLOSE)).toBe('1 February 2025');
  });
});

const EVENT_SLUG = 'example-conf-2027';
const params = Promise.resolve({ eventSlug: EVENT_SLUG });

function mockEvent(overrides: {
  cfpOpen: boolean;
  cfpCloseDate: Date | null;
  status?: string;
  endDate?: Date | null;
}) {
  mocks.eventFindUnique.mockResolvedValue({
    id: 'evt_example_2027',
    name: 'Example Conf',
    slug: EVENT_SLUG,
    cfpOpen: overrides.cfpOpen,
    cfpCloseDate: overrides.cfpCloseDate,
    status: overrides.status ?? 'PUBLISHED',
    endDate:
      overrides.endDate === undefined
        ? new Date('2027-06-01T00:00:00.000Z')
        : overrides.endDate,
    tracks: [],
  });
}

describe('public CFP page wiring (#1367)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW });
    mocks.loadPastTalkExamples.mockResolvedValue([]);
    mocks.getUser.mockResolvedValue({
      id: 'user_1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
      imageUrl: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('open + signed out shows the sign-up gate, not the form', async () => {
    mockEvent({ cfpOpen: true, cfpCloseDate: FUTURE_CLOSE });
    mocks.getUser.mockResolvedValue(null);

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('Create your speaker account to submit');
    expect(markup).toContain(
      `/sign-up?redirect_url=${encodeURIComponent(`/events/${EVENT_SLUG}/cfp`)}`
    );
    expect(markup).toContain(
      'A strong talk is a specific story from work: what you built'
    );
    expect(markup).not.toContain('name="firstName"');
    expect(mocks.loadPastTalkExamples).not.toHaveBeenCalled();
  });

  it('not-open-yet shows the status card and interest list, not the form', async () => {
    mockEvent({ cfpOpen: false, cfpCloseDate: FUTURE_CLOSE });

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('CFP Opens Soon');
    expect(markup).toContain('Join the speaker interest list');
    expect(markup).toContain(`/events/${EVENT_SLUG}/speak`);
    expect(markup).toContain(
      'The call for proposals hasn&#x27;t opened yet.'
    );
    expect(markup).not.toContain('Submit a Talk Proposal');
    expect(markup).not.toContain('name="firstName"');
    expect(markup).not.toContain('CFP Closed');
    expect(mocks.loadPastTalkExamples).not.toHaveBeenCalled();
  });

  it('speakers page renders the permanent body with the existing interest-list fields', async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: 'evt_example_2027',
      name: 'Example Conf',
      slug: EVENT_SLUG,
      scheduleStatus: 'PUBLISHED',
      startDate: new Date('2027-05-30T00:00:00.000Z'),
      endDate: new Date('2027-06-01T00:00:00.000Z'),
      timezone: 'UTC',
      status: 'PUBLISHED',
      eventType: 'CONFERENCE',
      features: null,
      cfpOpen: false,
      cfpCloseDate: FUTURE_CLOSE,
      sessions: [],
    });

    const markup = renderToStaticMarkup(
      await EventSpeakersPage({ params }),
    );

    expect(markup).toContain('Speakers');
    expect(markup).toContain('Example Conf');
    expect(markup).toContain('The 2027 speaker lineup will be announced after selections.');
    expect(markup).toContain('Speak at Example Conf');
    expect(markup).toContain(
      'We want talks from people who have shipped AI at work: what you built, what broke, and what you would do differently.'
    );
    expect(markup).toContain(
      'Create a free speaker account, add your profile, and submit your talk.'
    );
    expect(markup).toContain('The call for proposals hasn&#x27;t opened yet.');
    expect(markup).toContain(`/events/${EVENT_SLUG}/speak`);
    expect(markup).toContain('Get notified when the CFP opens');
    expect(markup).not.toContain(`/events/${EVENT_SLUG}/cfp`);
  });

  it('open shows the submission form and the closing-date sentence', async () => {
    mockEvent({ cfpOpen: true, cfpCloseDate: FUTURE_CLOSE });

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('Submit a Talk Proposal');
    expect(markup).toContain('name="firstName"');
    expect(markup).toContain('Speaker Information');
    expect(markup).toContain(
      'The call for proposals is open. It closes on 1 February 2027.'
    );
    expect(markup).not.toContain('CFP Opens Soon');
    expect(markup).not.toContain('CFP Closed');
    expect(markup).not.toContain('Join the speaker interest list');

    // The close date is stated once, in the spec's wording. The form used to
    // carry its own US-style "CFP closes on February 1, 2027" line; keeping
    // both stacked two differently-formatted dates under one heading.
    expect(markup).not.toContain('CFP closes on');
    expect(markup).not.toContain('February 1, 2027');
    expect(markup.match(/1 February 2027/g)).toHaveLength(1);
    expect(mocks.loadPastTalkExamples).toHaveBeenCalledWith({
      eventId: 'evt_example_2027',
      limit: 5,
    });
  });

  it('open with no close date still shows the form and the no-date sentence', async () => {
    mockEvent({ cfpOpen: true, cfpCloseDate: null });

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('Submit a Talk Proposal');
    expect(markup).toContain('The call for proposals is open.');
    expect(markup).not.toMatch(/It closes on/);
  });

  it('closed shows the status card only — no form, no interest-list CTA', async () => {
    mockEvent({ cfpOpen: false, cfpCloseDate: PAST_CLOSE });

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('CFP Closed');
    expect(markup).toContain(
      'The call for proposals closed on 1 February 2025.'
    );
    expect(markup).not.toContain('Submit a Talk Proposal');
    expect(markup).not.toContain('name="firstName"');
    expect(markup).not.toContain('Join the speaker interest list');
    expect(markup).not.toContain(`/events/${EVENT_SLUG}/speak`);
    expect(markup).not.toContain('CFP Opens Soon');
    expect(mocks.loadPastTalkExamples).not.toHaveBeenCalled();
  });

  it('an open flag on a cancelled event does not show the form or a CTA', async () => {
    mockEvent({
      cfpOpen: true,
      cfpCloseDate: FUTURE_CLOSE,
      status: 'CANCELLED',
    });

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('CFP Closed');
    expect(markup).not.toContain('Submit a Talk Proposal');
    expect(markup).not.toContain('Join the speaker interest list');
    expect(markup).not.toContain(`/events/${EVENT_SLUG}/speak`);
    expect(markup).not.toContain(`/events/${EVENT_SLUG}/cfp`);
  });

  it('an open flag after the event end does not show the form or a CTA', async () => {
    mockEvent({
      cfpOpen: true,
      cfpCloseDate: FUTURE_CLOSE,
      status: 'PUBLISHED',
      endDate: new Date('2026-01-01T00:00:00.000Z'),
    });

    const markup = renderToStaticMarkup(await CfpPage({ params }));

    expect(markup).toContain('The call for proposals is closed.');
    expect(markup).not.toContain('Submit a Talk Proposal');
    expect(markup).not.toContain('Join the speaker interest list');
    expect(markup).not.toContain('It closes on');
  });
});

describe('resolveCfpEligibility (#2079)', () => {
  const futureEnd = new Date('2027-06-01T00:00:00.000Z');
  const close = new Date('2027-02-01T00:00:00.000Z');

  it('is open only when the flag is on, the deadline has not passed, and the event is still live', () => {
    expect(
      resolveCfpEligibility({
        cfpOpen: true,
        cfpCloseDate: close,
        status: 'PUBLISHED',
        endDate: futureEnd,
        now: new Date(close.getTime()),
      }),
    ).toEqual({ eligible: true, reason: 'open' });
  });

  it('treats the close instant as still eligible and the next millisecond as closed', () => {
    const atClose = resolveCfpEligibility({
      cfpOpen: true,
      cfpCloseDate: close,
      status: 'PUBLISHED',
      endDate: futureEnd,
      now: new Date(close.getTime()),
    });
    const afterClose = resolveCfpEligibility({
      cfpOpen: true,
      cfpCloseDate: close,
      status: 'PUBLISHED',
      endDate: futureEnd,
      now: new Date(close.getTime() + 1),
    });
    expect(atClose.reason).toBe('open');
    expect(afterClose).toEqual({ eligible: false, reason: 'closed' });
  });

  it('does not let cfpOpen override a past close date', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: true,
      cfpCloseDate: PAST_CLOSE,
      status: 'PUBLISHED',
      endDate: futureEnd,
      now: NOW,
    });
    expect(
      resolveCfpEligibility({
        cfpOpen: true,
        cfpCloseDate: PAST_CLOSE,
        status: 'PUBLISHED',
        endDate: futureEnd,
        now: NOW,
      }).reason,
    ).toBe('closed');
    expect(copy.state).toBe('closed');
    expect(copy.showInterestList).toBe(false);
    expect(copy.body).toBe('The call for proposals closed on 1 February 2025.');
  });

  it.each([
    ['event-cancelled', { status: 'CANCELLED', endDate: futureEnd, cfpCloseDate: close }],
    ['event-completed', { status: 'COMPLETED', endDate: futureEnd, cfpCloseDate: close }],
    ['event-ended', { status: 'PUBLISHED', endDate: new Date('2026-01-01T00:00:00.000Z'), cfpCloseDate: close }],
    ['not-open', { status: 'PUBLISHED', endDate: futureEnd, cfpCloseDate: close, cfpOpen: false }],
  ] as const)('rejects %s without an interest-list claim', (reason, overrides) => {
    const eligibility = resolveCfpEligibility({
      cfpOpen: true,
      now: NOW,
      ...overrides,
    });
    expect(eligibility).toEqual({ eligible: false, reason });
    const copy = resolveCfpPublicCopy({
      cfpOpen: true,
      now: NOW,
      ...overrides,
    });
    expect(copy.showInterestList).toBe(reason === 'not-open');
    expect(copy.state).toBe(reason === 'not-open' ? 'not-open-yet' : 'closed');
  });

  it('keeps a missing status and end date eligible-neutral', () => {
    expect(
      resolveCfpEligibility({
        cfpOpen: true,
        cfpCloseDate: null,
        now: NOW,
      }),
    ).toEqual({ eligible: true, reason: 'open' });
  });
});

describe('buildCfpInvitationCopy (#2079)', () => {
  const base = {
    eventName: 'Northwind Summit',
    eventSlug: 'northwind-summit',
    startDate: new Date('2027-04-12T15:00:00.000Z'),
    timezone: 'America/New_York',
  };

  function expectDecemberFirstOfYear(close: string) {
    const copy = buildCfpInvitationCopy({ ...base, cfpCloseDate: new Date(close) });
    expect(copy.heading).toBe('Call for proposals is open');
    expect(copy.body).toBe(
      "We want the best and brightest speakers for Northwind Summit. We're collecting speaker submissions through December 2026. We'll start making selections after the first of the year. We expect a large number of submissions this year, so please be patient.",
    );
    expect(copy.lineup).toBe(
      'The 2027 speaker lineup will be announced after selections.',
    );
    expect(copy.primaryCta).toEqual({
      label: 'Submit a talk',
      href: '/events/northwind-summit/cfp',
    });
    expect(copy.secondaryCta).toEqual({
      label: 'Create or manage your profile',
      href: '/profile',
    });
    expect(copy.body).not.toMatch(/All Things AI/);
  }

  it('reads December and the first of the year from 2026-12-31T23:59:59Z in America/New_York', () => {
    expectDecemberFirstOfYear('2026-12-31T23:59:59Z');
  });

  it('reads December and the first of the year from 2027-01-01T00:00:00Z in America/New_York', () => {
    expectDecemberFirstOfYear('2027-01-01T00:00:00Z');
  });

  function expectThroughAndAfter(close: string, through: string, after: string) {
    const copy = buildCfpInvitationCopy({ ...base, cfpCloseDate: new Date(close) });
    expect(copy.body).toContain(`We're collecting speaker submissions through ${through}.`);
    expect(copy.body).toContain(`We'll start making selections after ${after}.`);
  }

  it('fixture (c) 2027-02-01T05:00:00Z local midnight reads through January 2027 and after 1 February', () => {
    expectThroughAndAfter('2027-02-01T05:00:00.000Z', 'January 2027', '1 February');
  });

  it('fixture (d) 2027-01-31T23:59:59Z reads through January 2027 and after 1 February', () => {
    expectThroughAndAfter('2027-01-31T23:59:59.000Z', 'January 2027', '1 February');
  });

  it('keeps selections on the civil day after the last accepted day across DST and month ends', () => {
    const timeZone = 'America/New_York';
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    const closes: Date[] = [];
    const pushRange = (startIso: string, endIso: string, stepHours: number) => {
      const end = Date.parse(endIso);
      for (let t = Date.parse(startIso); t <= end; t += stepHours * 60 * 60 * 1000) {
        closes.push(new Date(t));
      }
    };
    // Year boundary and the January/February month ends, including local midnight.
    pushRange('2026-12-30T00:00:00Z', '2027-02-03T12:00:00Z', 6);
    // Spring-forward (2027-03-14) and fall-back (2027-11-07) in America/New_York.
    pushRange('2027-03-12T00:00:00Z', '2027-03-16T12:00:00Z', 3);
    pushRange('2027-11-05T00:00:00Z', '2027-11-09T12:00:00Z', 3);
    for (let month = 1; month <= 12; month += 1) {
      closes.push(new Date(Date.UTC(2027, month - 1, 1, 4, 0, 0)));
      closes.push(new Date(Date.UTC(2027, month - 1, 1, 5, 0, 0)));
      closes.push(new Date(Date.UTC(2027, month - 1, 0, 23, 59, 59)));
    }

    const zonedYmd = (date: Date) => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(date);
      const value = (type: Intl.DateTimeFormatPartTypes) =>
        Number(parts.find((part) => part.type === type)?.value);
      return { year: value('year'), month: value('month'), day: value('day') };
    };
    const utcDay = (ymd: { year: number; month: number; day: number }) =>
      Date.UTC(ymd.year, ymd.month - 1, ymd.day);

    for (const close of closes) {
      const copy = buildCfpInvitationCopy({ ...base, cfpCloseDate: close, timezone: timeZone });
      const accepted = zonedYmd(new Date(close.getTime() - 1));
      const through = copy.body.match(/through ([A-Z][a-z]+) (\d{4})\./);
      expect(through?.[1], close.toISOString()).toBe(months[accepted.month - 1]);
      expect(through?.[2], close.toISOString()).toBe(String(accepted.year));

      const dayAfter = new Date(Date.UTC(accepted.year, accepted.month - 1, accepted.day + 1));
      const earliest = {
        year: dayAfter.getUTCFullYear(),
        month: dayAfter.getUTCMonth() + 1,
        day: dayAfter.getUTCDate(),
      };
      const firstOfYear = copy.body.includes('after the first of the year');
      const selections = firstOfYear
        ? { year: accepted.year + 1, month: 1, day: 1 }
        : (() => {
            const match = copy.body.match(/after (\d+) ([A-Z][a-z]+)\./);
            const month = months.indexOf(match?.[2] ?? '') + 1;
            const day = Number(match?.[1]);
            let year = accepted.year;
            if (Date.UTC(year, month - 1, day) <= utcDay(accepted)) year += 1;
            return { year, month, day };
          })();
      // Selections are the civil day after the through-month's last accepted day.
      expect(utcDay(selections), close.toISOString()).toBeGreaterThanOrEqual(utcDay(earliest));
      expect(selections, close.toISOString()).toEqual(earliest);
      expect(accepted.year * 12 + accepted.month).toBeLessThanOrEqual(
        selections.year * 12 + selections.month,
      );
    }
  });

  it('drops the selections sentence when there is no close date', () => {
    const copy = buildCfpInvitationCopy({ ...base, cfpCloseDate: null });
    expect(copy.body).toBe(
      "We want the best and brightest speakers for Northwind Summit. We're collecting speaker submissions now. We expect a large number of submissions this year, so please be patient.",
    );
    expect(copy.body).not.toContain('selections');
  });

  it('does not hardcode a month, a year, or a tenant into the invitation helper', () => {
    const stripHeader = (source: string) => source.replace(/^\/\*\*[\s\S]*?\*\/\s*/, '');
    const invitation = readFileSync(resolve('src/lib/cfp-public-copy.ts'), 'utf8');
    const helperBody = invitation.slice(invitation.indexOf('export function buildCfpInvitationCopy'));
    const eligibility = stripHeader(readFileSync(resolve('src/lib/cfp-eligibility.ts'), 'utf8'));
    for (const source of [helperBody, eligibility]) {
      expect(source).not.toMatch(/\bDecember\b/);
      expect(source).not.toMatch(/(?<!#)\b20\d{2}\b/);
      expect(source).not.toMatch(/All Things AI/);
    }
  });

  it('derives the lineup year in the event timezone', () => {
    const copy = buildCfpInvitationCopy({
      ...base,
      startDate: new Date('2027-01-01T03:00:00Z'),
      cfpCloseDate: null,
    });
    expect(copy.lineup).toBe(
      'The 2026 speaker lineup will be announced after selections.',
    );
  });
});
