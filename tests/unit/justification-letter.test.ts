/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  composeJustificationLetter,
  composeJustificationSubject,
  DEFAULT_VALUE_BULLETS,
  formatEventDateRange,
  formatLetterPrice,
  formatVenuePhrase,
  MAX_VALUE_BULLETS,
  parseValueBullets,
  resolveJustificationConfig,
  type ComposeJustificationLetterInput,
  type JustificationEventFacts,
} from '@/lib/justification-letter';

const now = new Date('2026-08-04T12:00:00.000Z');

const event: JustificationEventFacts = {
  name: 'All Things AI 2027',
  // 9:00am Eastern on Mar 15 2027.
  startDate: new Date('2027-03-15T13:00:00.000Z'),
  endDate: null,
  timezone: 'America/New_York',
  websiteUrl: 'https://allthingsai.org',
  supportEmail: 'info@allthingsai.org',
  venue: {
    name: 'Durham Convention Center',
    city: 'Durham',
    state: 'NC',
  },
};

const ticket = {
  name: 'Early Bird',
  price: 29700,
  saleEndsAt: new Date('2027-01-15T05:00:00.000Z'),
};

const config = resolveJustificationConfig(
  {
    valueBullets: ['Bring back a working playbook.'],
    roiHourlyRate: 75,
    roiHoursSavedPerWeek: 2,
    showRoiMath: true,
    showKnowledgeShare: true,
  },
  event
);

const form = {
  attendeeName: 'Dana Reyes',
  role: 'operations manager',
  managerName: 'Sam',
  goal: '',
};

function compose(overrides: Partial<ComposeJustificationLetterInput> = {}) {
  return composeJustificationLetter({
    event,
    ticket,
    config,
    form,
    now,
    ...overrides,
  });
}

describe('parseValueBullets', () => {
  it('drops non-strings, blanks, and trims survivors', () => {
    expect(parseValueBullets(['  a  ', '', 42, null, 'b'])).toEqual(['a', 'b']);
  });

  it('returns an empty array for non-array input', () => {
    expect(parseValueBullets(null)).toEqual([]);
    expect(parseValueBullets('nope')).toEqual([]);
    expect(parseValueBullets({ 0: 'a' })).toEqual([]);
  });

  it('caps at MAX_VALUE_BULLETS', () => {
    const many = Array.from({ length: 12 }, (_, i) => `bullet ${i}`);
    expect(parseValueBullets(many)).toHaveLength(MAX_VALUE_BULLETS);
  });
});

describe('resolveJustificationConfig', () => {
  it('falls back to default bullets when none are configured', () => {
    const resolved = resolveJustificationConfig(null, event);
    expect(resolved.valueBullets).toEqual([...DEFAULT_VALUE_BULLETS]);
  });

  it('derives the receipt line from supportEmail when unset', () => {
    const resolved = resolveJustificationConfig(null, event);
    expect(resolved.receiptLine).toContain('info@allthingsai.org');
  });

  it('leaves the receipt line null when there is no supportEmail', () => {
    const resolved = resolveJustificationConfig(null, { supportEmail: null });
    expect(resolved.receiptLine).toBeNull();
  });

  it('rejects zero and negative ROI inputs rather than rendering them', () => {
    const resolved = resolveJustificationConfig(
      { roiHourlyRate: 0, roiHoursSavedPerWeek: -3 },
      event
    );
    expect(resolved.roiHourlyRate).toBeNull();
    expect(resolved.roiHoursSavedPerWeek).toBeNull();
  });

  it('defaults both toggles on when the row is absent', () => {
    const resolved = resolveJustificationConfig(null, event);
    expect(resolved.showRoiMath).toBe(true);
    expect(resolved.showKnowledgeShare).toBe(true);
  });
});

describe('formatting helpers', () => {
  it('formats whole-dollar prices without cents', () => {
    expect(formatLetterPrice(29700)).toBe('$297');
    expect(formatLetterPrice(129900)).toBe('$1,299');
  });

  it('keeps cents when a price actually has them', () => {
    expect(formatLetterPrice(29750)).toBe('$297.50');
  });

  it('formats the date in the EVENT timezone, not the server zone', () => {
    // 01:00 UTC on Mar 16 is still Mar 15 in New York — the letter must say
    // March 15, which is what the attendee's manager will see on the site.
    const lateNight = {
      ...event,
      startDate: new Date('2027-03-16T01:00:00.000Z'),
    };
    expect(formatEventDateRange(lateNight)).toContain('March 15, 2027');
  });

  it('renders a range only for genuinely multi-day events', () => {
    expect(formatEventDateRange(event)).toBe('Monday, March 15, 2027');
    const multi = {
      ...event,
      endDate: new Date('2027-03-17T21:00:00.000Z'),
    };
    expect(formatEventDateRange(multi)).toContain('through');
  });

  it('treats a same-day endDate as a single day', () => {
    const sameDay = {
      ...event,
      endDate: new Date('2027-03-15T22:00:00.000Z'),
    };
    expect(formatEventDateRange(sameDay)).not.toContain('through');
  });

  it('degrades cleanly when the venue is missing', () => {
    expect(formatVenuePhrase(null)).toBeNull();
    expect(
      formatVenuePhrase({ name: '', city: 'Durham', state: 'NC' })
    ).toBe('Durham, NC');
  });
});

describe('composeJustificationLetter', () => {
  it('uses the event name in the subject', () => {
    expect(composeJustificationSubject(event)).toBe(
      'Professional development request — All Things AI 2027'
    );
  });

  it('includes the real ticket name and price', () => {
    expect(compose().body).toContain('The Early Bird ticket is $297.');
  });

  it('addresses the manager and signs the attendee', () => {
    const body = compose().body;
    expect(body).toContain('Hi Sam,');
    expect(body).toContain('Dana Reyes');
  });

  it('falls back to placeholders for empty name fields', () => {
    const body = compose({
      form: { ...form, attendeeName: '  ', managerName: '' },
    }).body;
    expect(body).toContain('Hi [Manager name],');
    expect(body).toContain('[Your name]');
  });

  it('computes the ROI math from the configured inputs', () => {
    // 2 h/wk * 52 = 104 h/yr, * $75 = $7,800.
    const body = compose().body;
    expect(body).toContain('104 hours');
    expect(body).toContain('$7,800');
  });

  it('uses "an" before rates that are spoken with a leading vowel', () => {
    // "$85/hour" is read "eighty-five", so "a $85/hour rate" is wrong.
    const eighties = resolveJustificationConfig(
      { roiHourlyRate: 85, roiHoursSavedPerWeek: 1 },
      event
    );
    expect(compose({ config: eighties }).body).toContain('at an $85/hour');

    const eighteen = resolveJustificationConfig(
      { roiHourlyRate: 18, roiHoursSavedPerWeek: 1 },
      event
    );
    expect(compose({ config: eighteen }).body).toContain('at an $18/hour');
  });

  it('uses "a" for rates spoken with a leading consonant', () => {
    // 111 is spoken "one hundred eleven" — consonant, despite containing 11.
    for (const [rate, article] of [
      [75, 'a'],
      [111, 'a'],
      [200, 'a'],
    ] as const) {
      const cfg = resolveJustificationConfig(
        { roiHourlyRate: rate, roiHoursSavedPerWeek: 1 },
        event
      );
      expect(compose({ config: cfg }).body).toContain(
        `at ${article} $${rate}/hour`
      );
    }
  });

  it('omits the ROI paragraph entirely when an input is missing', () => {
    const partial = resolveJustificationConfig(
      { roiHourlyRate: 75, roiHoursSavedPerWeek: null },
      event
    );
    expect(compose({ config: partial }).body).not.toContain('On cost:');
  });

  it('omits the ROI paragraph when the toggle is off', () => {
    const off = resolveJustificationConfig(
      { roiHourlyRate: 75, roiHoursSavedPerWeek: 2, showRoiMath: false },
      event
    );
    expect(compose({ config: off }).body).not.toContain('On cost:');
  });

  it('includes the deadline sentence when the tier is still on sale', () => {
    expect(compose().body).toContain('Early Bird pricing ends January 15, 2027');
  });

  it('omits the deadline sentence once the deadline has passed', () => {
    const expired = { ...ticket, saleEndsAt: new Date('2026-01-01T00:00:00.000Z') };
    expect(compose({ ticket: expired }).body).not.toContain('pricing ends');
  });

  it('omits the deadline sentence when the tier has no end date', () => {
    const openEnded = { ...ticket, saleEndsAt: null };
    expect(compose({ ticket: openEnded }).body).not.toContain('pricing ends');
  });

  it('drops ticket-price language when no ticket type is on sale', () => {
    const body = compose({ ticket: null }).body;
    expect(body).not.toContain('ticket is');
    expect(body).not.toContain('$297');
    expect(body).not.toContain('pricing ends');
    // The ROI math is about hours saved, not the ticket, so it legitimately
    // survives — and must not accidentally reference a price that is absent.
    expect(body).toContain('On cost:');
    expect(body).not.toContain('against a');
  });

  it('drops the knowledge-share line when toggled off', () => {
    const off = resolveJustificationConfig({ showKnowledgeShare: false }, event);
    expect(compose({ config: off }).body).not.toContain('debrief');
  });

  it('renders the attendee goal when provided and omits it when blank', () => {
    const withGoal = compose({
      form: { ...form, goal: 'A rollout plan for our intake workflow' },
    }).body;
    expect(withGoal).toContain(
      'what I want to bring back: A rollout plan for our intake workflow.'
    );
    expect(compose().body).not.toContain('what I want to bring back');
  });

  it('preserves the goal verbatim, including acronyms', () => {
    const body = compose({
      form: { ...form, goal: 'AI agents we can actually deploy' },
    }).body;
    expect(body).toContain('AI agents we can actually deploy.');
  });

  it('does not double up terminal punctuation on the goal', () => {
    const body = compose({
      form: { ...form, goal: 'Something we can ship?' },
    }).body;
    expect(body).toContain('Something we can ship?');
    expect(body).not.toContain('ship?.');
  });

  it('honors organizer intro and closing overrides', () => {
    const overridden = resolveJustificationConfig(
      { introOverride: 'Custom opening.', closingOverride: 'Custom closing.' },
      event
    );
    const body = compose({ config: overridden }).body;
    expect(body).toContain('Custom opening.');
    expect(body).toContain('Custom closing.');
    expect(body).not.toContain("I'd like approval to attend");
  });

  it('never emits a bare placeholder token for a missing fact', () => {
    const bare = compose({
      event: {
        ...event,
        websiteUrl: null,
        supportEmail: null,
        venue: null,
        endDate: null,
      },
      ticket: null,
      config: resolveJustificationConfig(null, { supportEmail: null }),
    }).body;
    expect(bare).not.toMatch(/\[(?!Your name|Manager name)[^\]]+\]/);
    expect(bare).not.toContain('undefined');
    expect(bare).not.toContain('null');
    expect(bare).not.toContain('NaN');
  });
});
