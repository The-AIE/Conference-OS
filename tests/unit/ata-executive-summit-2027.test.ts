/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'date-fns';
import { describe, expect, it, vi } from 'vitest';
import {
  SUMMIT_EVENT,
  SUMMIT_EVENT_SLUG,
  SUMMIT_VENUE,
  diffSummitEvent,
  syncSummitEvent,
} from '../../scripts/lib/all-things-ai-executive-summit-2027.mjs';
import { eventCalendarDays } from '../../src/lib/event-calendar';

const root = join(__dirname, '../..');

describe('All Things AI Executive Summit 2027 event definition', () => {
  it('carries the published facts only', () => {
    expect(SUMMIT_EVENT_SLUG).toBe('all-things-ai-executive-summit-2027');
    expect(SUMMIT_EVENT.slug).toBe(SUMMIT_EVENT_SLUG);
    expect(SUMMIT_EVENT.name).toBe('All Things AI Executive Summit');
    expect(SUMMIT_EVENT.description).toBe(
      'An AI business summit for executives, the day after All Things AI 2027. A separate event with screened participation.'
    );
    expect(SUMMIT_EVENT.websiteUrl).toBe('https://allthingsai.org/executive-summit');
    expect(SUMMIT_VENUE).toMatchObject({ name: 'Venue to be announced', city: 'Raleigh', state: 'NC' });
  });

  it('is April 21, 2027 as the site renders it and in Raleigh time', () => {
    expect(SUMMIT_EVENT.timezone).toBe('America/New_York');
    // Site label semantics (date-fns in the UTC server process).
    expect(format(SUMMIT_EVENT.startDate, 'MMMM d, yyyy')).toBe('April 21, 2027');
    expect(format(SUMMIT_EVENT.endDate, 'MMMM d, yyyy')).toBe('April 21, 2027');
    // And the same day in the event's own timezone.
    const ny = (d: Date) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
    expect(ny(SUMMIT_EVENT.startDate)).toBe('2027-04-21');
    expect(ny(SUMMIT_EVENT.endDate)).toBe('2027-04-21');
    expect(eventCalendarDays(SUMMIT_EVENT)).toEqual({
      start: '2027-04-21',
      endInclusive: '2027-04-21',
      endExclusive: '2027-04-22',
    });
  });

  it('is announced but cannot take money or open submissions', () => {
    expect(SUMMIT_EVENT.status).toBe('PUBLISHED');
    expect(SUMMIT_EVENT.visibility).toBe('PUBLIC');
    expect(SUMMIT_EVENT.ticketSaleOpen).toBe(false);
    expect(SUMMIT_EVENT.externalTicketUrl).toBeNull();
    expect(SUMMIT_EVENT.cfpOpen).toBe(false);
    expect(SUMMIT_EVENT.scholarshipOpen).toBe(false);
    expect(Object.isFrozen(SUMMIT_EVENT)).toBe(true);
  });

  it('diffs field by field, comparing dates by instant', () => {
    expect(diffSummitEvent({ ...SUMMIT_EVENT, startDate: new Date(SUMMIT_EVENT.startDate) })).toEqual([]);
    expect(diffSummitEvent({ ...SUMMIT_EVENT, ticketSaleOpen: true })).toEqual([
      { field: 'ticketSaleOpen', from: true, to: false },
    ]);
    expect(diffSummitEvent(null).map((c) => c.field)).toContain('slug');
  });

  it('writer never creates tickets, sessions, or deletes, and needs an explicit target', () => {
    const cli = readFileSync(
      join(root, 'scripts/create-all-things-ai-executive-summit-2027.mjs'),
      'utf8'
    );
    const lib = readFileSync(
      join(root, 'scripts/lib/all-things-ai-executive-summit-2027.mjs'),
      'utf8'
    );
    expect(cli).toContain('process.env.TARGET_DATABASE_URL');
    expect(cli).toContain('--dry-run');
    expect(cli).toContain('--apply');
    for (const src of [cli, lib]) {
      expect(src).not.toMatch(/dotenv|loadEnv/);
      expect(src).not.toMatch(/ticketType|\.session\.|\.track\.|registration\./);
      expect(src).not.toMatch(/\.delete(Many)?\(/);
    }
  });
});

function fakeDb(opts: { event?: Record<string, unknown> | null; venue?: { id: string } | null }) {
  return {
    event: {
      findUnique: vi.fn(async () => opts.event ?? null),
      create: vi.fn(async () => ({ id: 'evt_new' })),
      update: vi.fn(async () => ({ id: 'evt_1' })),
    },
    venue: {
      findFirst: vi.fn(async () => opts.venue ?? null),
      create: vi.fn(async () => ({ id: 'ven_new' })),
    },
  };
}

function writes(db: ReturnType<typeof fakeDb>) {
  return (
    db.event.create.mock.calls.length +
    db.event.update.mock.calls.length +
    db.venue.create.mock.calls.length
  );
}

describe('syncSummitEvent (writer behavior)', () => {
  it('dry run on an empty DB writes nothing and reports the venue it would create', async () => {
    const db = fakeDb({});
    const lines: string[] = [];
    expect(await syncSummitEvent(db, { apply: false, log: (l: string) => lines.push(l) })).toBe('would-create');
    expect(writes(db)).toBe(0);
    expect(lines.join('\n')).toContain('(would create)');
  });

  it('apply on an empty DB creates the venue, then the event linked to it', async () => {
    const db = fakeDb({});
    expect(await syncSummitEvent(db, { apply: true })).toBe('created');
    expect(db.venue.create).toHaveBeenCalledTimes(1);
    expect(db.event.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ slug: SUMMIT_EVENT_SLUG, venueId: 'ven_new', ticketSaleOpen: false }) })
    );
  });

  it('apply reuses an existing placeholder venue', async () => {
    const db = fakeDb({ venue: { id: 'ven_1' } });
    await syncSummitEvent(db, { apply: true });
    expect(db.venue.create).not.toHaveBeenCalled();
    expect(db.event.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'ven_1' }) })
    );
  });

  it('rerun against an existing event without --sync writes nothing (not even the venue)', async () => {
    const db = fakeDb({ event: { id: 'evt_1', ...SUMMIT_EVENT, venueId: null, ticketSaleOpen: true } });
    const lines: string[] = [];
    expect(await syncSummitEvent(db, { apply: true, log: (l: string) => lines.push(l) })).toBe('diff-only');
    expect(writes(db)).toBe(0);
    expect(db.venue.findFirst).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('Nothing written');
  });

  it('existing event matching the definition is left alone', async () => {
    const db = fakeDb({ event: { id: 'evt_1', ...SUMMIT_EVENT, venueId: 'ven_1' } });
    expect(await syncSummitEvent(db, { apply: true, sync: true })).toBe('unchanged');
    expect(writes(db)).toBe(0);
  });

  it('--apply --sync updates only the differing fields and links the venue', async () => {
    const db = fakeDb({ event: { id: 'evt_1', ...SUMMIT_EVENT, venueId: null, ticketSaleOpen: true } });
    expect(await syncSummitEvent(db, { apply: true, sync: true })).toBe('synced');
    expect(db.event.update).toHaveBeenCalledWith({
      where: { id: 'evt_1' },
      data: { ticketSaleOpen: false, venueId: 'ven_new' },
    });
  });
});
