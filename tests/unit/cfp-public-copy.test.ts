/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CFP_NUDGE_EXPIRES_AT,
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

describe('resolveCfpPublicCopy (#1367)', () => {
  it('closed with a future close date is not-open-yet (future tense)', () => {
    const copy = resolveCfpPublicCopy({
      cfpOpen: false,
      cfpCloseDate: FUTURE_CLOSE,
      now: NOW,
    });
    expect(copy.state).toBe('not-open-yet');
    expect(copy.tense).toBe('future');
    expect(copy.heading).toBe('CFP Opens Soon');
    expect(copy.body).toBe(
      "The call for proposals hasn't opened yet — check back in October."
    );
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
    expect(copy.body).toBe(
      "The call for proposals hasn't opened yet — check back in October."
    );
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

describe('formatCfpCloseDate (#1367)', () => {
  it('formats day-month-year with no comma (issue copy table)', () => {
    expect(formatCfpCloseDate(FUTURE_CLOSE)).toBe('1 February 2027');
    expect(formatCfpCloseDate(PAST_CLOSE)).toBe('1 February 2025');
  });
});

const EVENT_SLUG = 'all-things-ai-2027';
const params = Promise.resolve({ eventSlug: EVENT_SLUG });

function mockEvent(overrides: {
  cfpOpen: boolean;
  cfpCloseDate: Date | null;
}) {
  mocks.eventFindUnique.mockResolvedValue({
    id: 'evt_ata_2027',
    name: 'All Things AI 2027',
    slug: EVENT_SLUG,
    cfpOpen: overrides.cfpOpen,
    cfpCloseDate: overrides.cfpCloseDate,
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
    expect(markup).toContain('https://allthingsai.org/speak');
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
      'The call for proposals hasn&#x27;t opened yet — check back in October.'
    );
    expect(markup).not.toContain('Submit a Talk Proposal');
    expect(markup).not.toContain('name="firstName"');
    expect(markup).not.toContain('CFP Closed');
    expect(mocks.loadPastTalkExamples).not.toHaveBeenCalled();
  });

  // The "check back in October" nudge is copy, not data — nothing in the
  // database can retire it, so it retires itself.
  describe('the check-back nudge expires on its own', () => {
    it('offers the month while the window is still open', () => {
      const copy = resolveCfpPublicCopy({
        cfpOpen: false,
        cfpCloseDate: FUTURE_CLOSE,
        now: new Date(CFP_NUDGE_EXPIRES_AT.getTime() - 1),
      });

      expect(copy.body).toContain('check back in October');
    });

    it('drops the month once the window has passed', () => {
      const copy = resolveCfpPublicCopy({
        cfpOpen: false,
        cfpCloseDate: FUTURE_CLOSE,
        now: CFP_NUDGE_EXPIRES_AT,
      });

      expect(copy.body).toBe("The call for proposals hasn't opened yet.");
      expect(copy.body).not.toContain('October');
      // Still the same state, still leading with the interest list.
      expect(copy.state).toBe('not-open-yet');
      expect(copy.showInterestList).toBe(true);
    });

    // Deliberate reminder: this fails in CI once real time passes the window,
    // so the copy gets revisited rather than quietly going stale. If you are
    // reading this because it went red — decide whether the CFP opened, and
    // either update the nudge or delete it and CFP_NUDGE_EXPIRES_AT with it.
    it('is still in the future (revisit the copy when this fails)', () => {
      expect(Date.now()).toBeLessThan(CFP_NUDGE_EXPIRES_AT.getTime());
    });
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
      eventId: 'evt_ata_2027',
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
});
