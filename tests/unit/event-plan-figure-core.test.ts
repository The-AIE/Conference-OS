/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  figureStaleState,
  formatFigureValue,
  parseFigureBinding,
  resolveFigureBinding,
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

  it('headroom(tuesday) is keynote capacity minus all ticket quantities', () => {
    const r = resolveFigureBinding({ kind: 'headroom', day: 'tuesday' }, input);
    // 3690 keynote - (2000+500+100+1700) = -610 (overbooked — the contradiction)
    expect(r.value).toBe(3690 - 4300);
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
});

describe('formatFigureValue', () => {
  it('formats cents as whole dollars and counts with grouping', () => {
    expect(formatFigureValue(2_210_840_00, 'cents')).toBe('$2,210,840');
    expect(formatFigureValue(3690, 'count')).toBe('3,690');
    expect(formatFigureValue(null, 'count')).toBe('—');
  });
});
