/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  effectiveFigureRejection,
  figureDisplayLabel,
  figureIsUnavailable,
  figureMetaLine,
  figureStaleState,
  formatFigureValue,
  parseFigureBinding,
  presentFigureCard,
  resolveFigureBinding,
  withoutExpiredFigureRejections,
  type FigureResolveInput,
} from '../../src/lib/event-plan-figure-core';

const input: FigureResolveInput = {
  event: { id: 'evt', totalCapacity: 3000 },
  rooms: [
    {
      id: 'r1',
      name: 'Ballroom ABC',
      capacity: 3690,
      roomType: 'MAIN_STAGE',
      isActive: true,
    },
    {
      id: 'r2',
      name: 'Ballroom AB',
      capacity: 2440,
      roomType: 'WORKSHOP',
      isActive: true,
    },
    {
      id: 'r3',
      name: 'Ballroom C',
      capacity: 720,
      roomType: 'WORKSHOP',
      isActive: true,
    },
    {
      id: 'r4',
      name: 'Unused',
      capacity: 9999,
      roomType: 'BREAKOUT',
      isActive: false,
    },
    {
      id: 'r5',
      name: 'Unknown cap',
      capacity: null,
      roomType: 'WORKSHOP',
      isActive: true,
    },
  ],
  ticketTypes: [
    {
      id: 't1',
      price: 129900,
      quantity: 2000,
      isScholarship: false,
      isComped: false,
    },
    {
      id: 't2',
      price: 0,
      quantity: 500,
      isScholarship: true,
      isComped: false,
    },
    {
      id: 't3',
      price: 0,
      quantity: 100,
      isScholarship: false,
      isComped: true,
    },
    {
      id: 't4',
      price: 29900,
      quantity: 1700,
      isScholarship: false,
      isComped: false,
    },
  ],
};

describe('parseFigureBinding', () => {
  it('accepts each resolver kind and drops unknown fields', () => {
    const r = parseFigureBinding({ kind: 'capacity', day: 'tuesday', junk: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.binding).toEqual({ kind: 'capacity', day: 'tuesday' });
  });

  it('rejects missing or invalid kind / day', () => {
    expect(parseFigureBinding(null).ok).toBe(false);
    expect(parseFigureBinding({ kind: 'budget' }).ok).toBe(false);
    expect(parseFigureBinding({ kind: 'capacity', day: 'friday' }).ok).toBe(
      false
    );
  });
});

describe('resolveFigureBinding', () => {
  it('capacity(monday) sums WORKSHOP rooms and skips inactive / null capacity', () => {
    const r = resolveFigureBinding({ kind: 'capacity', day: 'monday' }, input);
    expect(r.unit).toBe('count');
    expect(r.value).toBe(2440 + 720);
  });

  it('capacity(tuesday) sums KEYNOTE/MAIN_STAGE/BREAKOUT rooms', () => {
    const r = resolveFigureBinding({ kind: 'capacity', day: 'tuesday' }, input);
    expect(r.value).toBe(3690);
  });

  it('ticket_revenue sums price * quantity excluding comps and scholarships', () => {
    const r = resolveFigureBinding({ kind: 'ticket_revenue' }, input);
    expect(r.unit).toBe('cents');
    expect(r.value).toBe(129900 * 2000 + 29900 * 1700);
  });

  it('comped_bodies sums scholarship and comped quantities', () => {
    const r = resolveFigureBinding({ kind: 'comped_bodies' }, input);
    expect(r.value).toBe(600);
  });

  it('headroom(tuesday) is that day\'s room-type capacity minus all ticket quantities', () => {
    const r = resolveFigureBinding({ kind: 'headroom', day: 'tuesday' }, input);
    // DAY_ROOM_TYPES.tuesday = KEYNOTE / MAIN_STAGE / BREAKOUT.
    // Fixture MAIN_STAGE 3690; BREAKOUT is inactive. TicketType has no
    // valid-days field and capacity never day-filters tickets, so every
    // ticket quantity counts as day-valid: 2000+500+100+1700 = 4300.
    expect(r.value).toBe(3690 - 4300);
    expect(figureIsUnavailable(r)).toBe(false);
  });

  it('headroom(monday) uses WORKSHOP capacity minus all tickets', () => {
    const r = resolveFigureBinding({ kind: 'headroom', day: 'monday' }, input);
    expect(r.value).toBe(2440 + 720 - 4300);
    expect(r.capacityValue).toBe(2440 + 720);
    expect(r.ticketValue).toBe(4300);
  });

  it('headroom with no day (or day=all) keeps keynote-room capacity minus all tickets', () => {
    const unbound = resolveFigureBinding({ kind: 'headroom' }, input);
    const allDay = resolveFigureBinding({ kind: 'headroom', day: 'all' }, input);
    // KEYNOTE + MAIN_STAGE only — not BREAKOUT, not WORKSHOP.
    expect(unbound.value).toBe(3690 - 4300);
    expect(allDay.value).toBe(3690 - 4300);
    expect(figureIsUnavailable(unbound)).toBe(false);
    expect(figureIsUnavailable(allDay)).toBe(false);
  });

  it('headroom(tuesday) includes active BREAKOUT rooms that keynote-only matching would skip', () => {
    const withBreakout: FigureResolveInput = {
      ...input,
      rooms: [
        ...input.rooms,
        {
          id: 'r6',
          name: 'Breakout 1',
          capacity: 200,
          roomType: 'BREAKOUT',
          isActive: true,
        },
      ],
    };
    const tuesday = resolveFigureBinding(
      { kind: 'headroom', day: 'tuesday' },
      withBreakout
    );
    const unbound = resolveFigureBinding({ kind: 'headroom' }, withBreakout);
    expect(tuesday.value).toBe(3690 + 200 - 4300);
    expect(unbound.value).toBe(3690 - 4300);
  });

  it('empty room-type match is unavailable, not silently widened to all rooms', () => {
    const sundayCap = resolveFigureBinding(
      { kind: 'capacity', day: 'sunday' },
      input
    );
    const sundayHead = resolveFigureBinding(
      { kind: 'headroom', day: 'sunday' },
      input
    );
    // Old widen would have summed every active room (3690+2440+720).
    expect(sundayCap.value).toBeNull();
    expect(figureIsUnavailable(sundayCap)).toBe(true);
    expect(sundayCap.roomSetLabel).toBe('Expo · networking · registration');
    expect(sundayHead.value).toBeNull();
    expect(figureIsUnavailable(sundayHead)).toBe(true);

    const noKeynote: FigureResolveInput = {
      ...input,
      rooms: input.rooms.filter((r) => r.roomType === 'WORKSHOP'),
    };
    const unbound = resolveFigureBinding({ kind: 'headroom' }, noKeynote);
    expect(unbound.value).toBeNull();
    expect(figureIsUnavailable(unbound)).toBe(true);
    expect(unbound.roomSetLabel).toBe('Keynote · main stage');
  });

  it('event_capacity reads Event.totalCapacity, including the stale-vs-rooms case', () => {
    const r = resolveFigureBinding({ kind: 'event_capacity' }, input);
    expect(r.value).toBe(3000);
    const empty = resolveFigureBinding(
      { kind: 'event_capacity' },
      { ...input, event: { id: 'evt', totalCapacity: null } }
    );
    expect(empty.value).toBeNull();
  });
});

describe('figureStaleState', () => {
  it('flags a bound figure whose underlying data moved since acknowledgement', () => {
    expect(figureStaleState(3690, 3690)).toBe('ok');
    expect(figureStaleState(3000, 3690)).toBe('stale');
    expect(figureStaleState(3000, null)).toBe('unacked');
    expect(figureStaleState(null, 3000)).toBe('stale');
  });

  it('does not treat a matching value as silently updated', () => {
    expect(figureStaleState(585_686_00, 585_686_00)).toBe('ok');
  });

  it('treats unavailable figures as flagged and never ok, without throwing on null', () => {
    expect(() =>
      figureStaleState(null, null, { unavailable: true })
    ).not.toThrow();
    expect(figureStaleState(null, null, { unavailable: true })).toBe('unacked');
    expect(figureStaleState(null, undefined, { unavailable: true })).toBe(
      'unacked'
    );
    expect(figureStaleState(null, 1450, { unavailable: true })).toBe('stale');
    expect(figureStaleState(null, null, { unavailable: true })).not.toBe('ok');
    expect(figureStaleState(null, 1450, { unavailable: true })).not.toBe('ok');
  });
});

describe('figure presentation (labels, meta, unavailable card)', () => {
  it('derives a day suffix for day-bound headroom rather than using the stored title', () => {
    expect(
      figureDisplayLabel(
        { kind: 'headroom', day: 'tuesday' },
        'Tuesday keynote headroom'
      )
    ).toBe('Headroom \u2014 Tuesday');
    expect(
      figureDisplayLabel({ kind: 'headroom' }, 'Keynote headroom')
    ).toBe('Keynote headroom');
    expect(
      figureDisplayLabel(
        { kind: 'capacity', day: 'monday' },
        'Monday room capacity'
      )
    ).toBe('Monday room capacity');
  });

  it('headroom meta line is room-type set plus cap minus day-valid tickets', () => {
    const r = resolveFigureBinding({ kind: 'headroom', day: 'tuesday' }, input);
    expect(figureMetaLine({ kind: 'headroom', day: 'tuesday' }, r)).toBe(
      `Keynote \u00b7 main stage \u00b7 breakout \u2014 3,690 cap \u2212 4,300 day-valid tickets`
    );
    const unbound = resolveFigureBinding({ kind: 'headroom' }, input);
    expect(figureMetaLine({ kind: 'headroom' }, unbound)).toBe(
      `Keynote \u00b7 main stage \u2014 3,690 cap \u2212 4,300 tickets`
    );
  });

  it('unavailable presentation names the missing room-type set and is unacknowledgeable', () => {
    const r = resolveFigureBinding({ kind: 'headroom', day: 'sunday' }, input);
    const card = presentFigureCard(
      { kind: 'headroom', day: 'sunday' },
      r,
      'Sunday headroom'
    );
    expect(card.unavailable).toBe(true);
    expect(card.displayLabel).toBe('Headroom \u2014 Sunday');
    expect(card.display).toBe('Expo · networking · registration');
    expect(card.unavailableRoomSet).toBe('Expo · networking · registration');
    expect(card.meta).toBe(
      'Configure Sunday rooms, or rebind this figure to all days.'
    );
    expect(figureStaleState(r.value, null, { unavailable: true })).not.toBe(
      'ok'
    );
  });
});

describe('formatFigureValue', () => {
  it('formats cents as whole dollars and counts with grouping', () => {
    expect(formatFigureValue(2_210_840_00, 'cents')).toBe('$2,210,840');
    expect(formatFigureValue(3690, 'count')).toBe('3,690');
    expect(formatFigureValue(null, 'count')).toBe('—');
  });
});

// #1642 round-2 review: a client-held "value changed" rejection can
// outlive the condition that produced it (e.g. another operator removes
// the last matching room, or the value moves again, between the
// rejection and a later server refresh). effectiveFigureRejection is the
// pure render-time gate: unavailable always wins, and a rejection whose
// values no longer line up with the server's is expired, so the reviewer
// scenario (rejection shown red with a number while props say
// unavailable) is impossible by construction.
describe('effectiveFigureRejection', () => {
  const rejection = { wasValue: 10, liveValue: 20 };

  it('unavailable always wins over a stored rejection (the reviewer scenario)', () => {
    expect(
      effectiveFigureRejection({ unavailable: true, value: null }, rejection)
    ).toBeUndefined();
  });

  it('shows the rejection before props refresh (server value = what the operator saw)', () => {
    expect(
      effectiveFigureRejection({ unavailable: false, value: 10 }, rejection)
    ).toBe(rejection);
  });

  it('shows the rejection after props refresh to its live value', () => {
    expect(
      effectiveFigureRejection({ unavailable: false, value: 20 }, rejection)
    ).toBe(rejection);
  });

  it('expires the rejection when the value moves past it again', () => {
    expect(
      effectiveFigureRejection({ unavailable: false, value: 30 }, rejection)
    ).toBeUndefined();
  });

  it('expires the rejection when the figure becomes available again with a fresh value', () => {
    // Room removed (unavailable) then re-added with different capacity:
    // stored rejection must not resurface.
    expect(
      effectiveFigureRejection({ unavailable: false, value: 55 }, rejection)
    ).toBeUndefined();
  });

  it('returns undefined when there is no stored rejection', () => {
    expect(
      effectiveFigureRejection({ unavailable: false, value: 10 }, undefined)
    ).toBeUndefined();
  });

  it('handles null values without treating them as a match for a numeric rejection', () => {
    expect(
      effectiveFigureRejection({ unavailable: false, value: null }, rejection)
    ).toBeUndefined();
  });
});

// Round-3: gating at render is not enough. A suppressed-but-retained
// rejection matches again if the figure's value cycles back to
// wasValue/liveValue (room deactivated, then reactivated at old capacity).
describe('withoutExpiredFigureRejections', () => {
  const rejection = { wasValue: 10, liveValue: 20 };
  const stored = { fig1: rejection };

  it('returns the same object when every stored rejection is still coherent', () => {
    const next = withoutExpiredFigureRejections(
      [{ id: 'fig1', unavailable: false, value: 20 }],
      stored
    );
    expect(next).toBe(stored);
  });

  it('drops a rejection whose figure is unavailable so a later cycle-back cannot resurrect it', () => {
    const afterUnavailable = withoutExpiredFigureRejections(
      [{ id: 'fig1', unavailable: true, value: null }],
      stored
    );
    expect(afterUnavailable).not.toBe(stored);
    expect(afterUnavailable.fig1).toBeUndefined();

    // Contrast: retaining the entry would resurrect at the old liveValue.
    expect(
      effectiveFigureRejection(
        { unavailable: false, value: 20 },
        stored.fig1
      )
    ).toBe(rejection);
    expect(
      effectiveFigureRejection(
        { unavailable: false, value: 20 },
        afterUnavailable.fig1
      )
    ).toBeUndefined();
  });

  it('drops a rejection when the live value moves past wasValue/liveValue', () => {
    const afterMove = withoutExpiredFigureRejections(
      [{ id: 'fig1', unavailable: false, value: 30 }],
      stored
    );
    expect(afterMove.fig1).toBeUndefined();
    expect(
      effectiveFigureRejection(
        { unavailable: false, value: 20 },
        afterMove.fig1
      )
    ).toBeUndefined();
  });
});
