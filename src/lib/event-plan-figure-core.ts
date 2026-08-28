/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub plan-of-record derived figures (#1363).
 *
 * Pure resolvers for bindings against Room / TicketType / Event snapshots.
 * No Prisma / zod — unit-tested and safe to import from client display code.
 *
 * A bound figure is recomputed on read. It is never silently overwritten:
 * {@link figureStaleState} compares the live value to the last acknowledged
 * value so a ticket-quantity or room-capacity edit surfaces on the plan.
 */

export const FIGURE_KINDS = [
  'capacity',
  'ticket_revenue',
  'comped_bodies',
  'headroom',
  'event_capacity',
] as const;
export type FigureKind = (typeof FIGURE_KINDS)[number];

export const FIGURE_DAYS = ['sunday', 'monday', 'tuesday', 'all'] as const;
export type FigureDay = (typeof FIGURE_DAYS)[number];

export type FigureUnit = 'count' | 'cents';

export type FigureBinding =
  | { kind: 'capacity'; day?: FigureDay }
  | { kind: 'ticket_revenue' }
  | { kind: 'comped_bodies' }
  | { kind: 'headroom'; day?: FigureDay }
  | { kind: 'event_capacity' };

export type RoomSnapshot = {
  id: string;
  name: string;
  capacity: number | null;
  roomType: string;
  isActive?: boolean | null;
};

export type TicketTypeSnapshot = {
  id: string;
  price: number;
  quantity: number;
  isScholarship: boolean;
  isComped: boolean;
};

export type EventSnapshot = {
  id: string;
  totalCapacity: number | null;
};

export type FigureResolveInput = {
  event: EventSnapshot;
  rooms: readonly RoomSnapshot[];
  ticketTypes: readonly TicketTypeSnapshot[];
};

export type ResolvedFigureValue = {
  value: number | null;
  unit: FigureUnit;
};

export type FigureStaleState = 'ok' | 'stale' | 'unacked';

export type FigureDependant = {
  kind: 'section' | 'task';
  id: string;
  label: string;
};

const KEYNOTE_ROOM_TYPES = new Set(['KEYNOTE', 'MAIN_STAGE']);

const DAY_ROOM_TYPES: Record<Exclude<FigureDay, 'all'>, ReadonlySet<string>> = {
  sunday: new Set(['EXPO', 'NETWORKING', 'REGISTRATION']),
  monday: new Set(['WORKSHOP']),
  tuesday: new Set(['KEYNOTE', 'MAIN_STAGE', 'BREAKOUT']),
};

function isFigureKind(value: unknown): value is FigureKind {
  return (
    typeof value === 'string' &&
    (FIGURE_KINDS as readonly string[]).includes(value)
  );
}

function isFigureDay(value: unknown): value is FigureDay {
  return (
    typeof value === 'string' &&
    (FIGURE_DAYS as readonly string[]).includes(value)
  );
}

/**
 * Canonicalizing parser for `EventPlanFigure.bindingJson`.
 * Drops unknown fields; rejects junk.
 */
export function parseFigureBinding(
  value: unknown
): { ok: true; binding: FigureBinding } | { ok: false; error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Figure binding must be an object' };
  }
  const row = value as Record<string, unknown>;
  if (!isFigureKind(row.kind)) {
    return {
      ok: false,
      error: 'Figure binding kind must be capacity, ticket_revenue, comped_bodies, headroom, or event_capacity',
    };
  }
  if (row.kind === 'capacity' || row.kind === 'headroom') {
    let day: FigureDay | undefined;
    if (row.day !== undefined && row.day !== null) {
      if (!isFigureDay(row.day)) {
        return {
          ok: false,
          error: 'Figure binding day must be sunday, monday, tuesday, or all',
        };
      }
      day = row.day;
    }
    return {
      ok: true,
      binding: day ? { kind: row.kind, day } : { kind: row.kind },
    };
  }
  return { ok: true, binding: { kind: row.kind } };
}

function isUsableRoom(room: RoomSnapshot): boolean {
  return room.isActive !== false;
}

function roomsForDay(
  rooms: readonly RoomSnapshot[],
  day: FigureDay | undefined
): RoomSnapshot[] {
  const active = rooms.filter(isUsableRoom);
  if (!day || day === 'all') return active;
  const types = DAY_ROOM_TYPES[day];
  const matched = active.filter((r) => types.has(r.roomType));
  return matched.length > 0 ? matched : active;
}

function keynoteRooms(rooms: readonly RoomSnapshot[]): RoomSnapshot[] {
  const active = rooms.filter(isUsableRoom);
  const matched = active.filter((r) => KEYNOTE_ROOM_TYPES.has(r.roomType));
  return matched.length > 0 ? matched : active;
}

function sumCapacity(rooms: readonly RoomSnapshot[]): number {
  let total = 0;
  for (const room of rooms) {
    if (room.capacity != null && Number.isFinite(room.capacity) && room.capacity > 0) {
      total += room.capacity;
    }
  }
  return total;
}

function sumTicketQuantities(
  tickets: readonly TicketTypeSnapshot[],
  predicate: (t: TicketTypeSnapshot) => boolean
): number {
  let total = 0;
  for (const t of tickets) {
    if (!predicate(t)) continue;
    if (!Number.isFinite(t.quantity) || t.quantity < 0) continue;
    total += t.quantity;
  }
  return total;
}

/**
 * Resolve one binding against live Room / TicketType / Event snapshots.
 * Returns null value only for `event_capacity` when Event.totalCapacity is unset.
 */
export function resolveFigureBinding(
  binding: FigureBinding,
  input: FigureResolveInput
): ResolvedFigureValue {
  switch (binding.kind) {
    case 'capacity':
      return {
        value: sumCapacity(roomsForDay(input.rooms, binding.day)),
        unit: 'count',
      };
    case 'ticket_revenue': {
      let cents = 0;
      for (const t of input.ticketTypes) {
        if (t.isScholarship || t.isComped) continue;
        if (!Number.isFinite(t.price) || !Number.isFinite(t.quantity)) continue;
        if (t.price < 0 || t.quantity < 0) continue;
        cents += t.price * t.quantity;
      }
      return { value: cents, unit: 'cents' };
    }
    case 'comped_bodies':
      return {
        value: sumTicketQuantities(
          input.ticketTypes,
          (t) => t.isScholarship || t.isComped
        ),
        unit: 'count',
      };
    case 'headroom': {
      const cap = sumCapacity(keynoteRooms(input.rooms));
      const bodies = sumTicketQuantities(input.ticketTypes, () => true);
      return { value: cap - bodies, unit: 'count' };
    }
    case 'event_capacity':
      return {
        value:
          input.event.totalCapacity != null &&
          Number.isFinite(input.event.totalCapacity)
            ? input.event.totalCapacity
            : null,
        unit: 'count',
      };
  }
}

/**
 * A bound figure whose underlying data changed since last acknowledgement
 * is `stale`. Never-acknowledged figures are `unacked` so they are not
 * silently treated as current. Equal values are `ok`.
 */
export function figureStaleState(
  current: number | null,
  acknowledged: number | null | undefined
): FigureStaleState {
  if (acknowledged === undefined || acknowledged === null) return 'unacked';
  if (current === acknowledged) return 'ok';
  return 'stale';
}

export function formatFigureValue(
  value: number | null,
  unit: FigureUnit
): string {
  if (value == null) return '—';
  if (unit === 'cents') {
    const dollars = value / 100;
    return dollars.toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    });
  }
  return value.toLocaleString('en-US');
}

export function defaultAta2027FigureSpecs(): Array<{
  key: string;
  label: string;
  binding: FigureBinding;
  sectionNumbers: string[];
}> {
  return [
    {
      key: 'event_capacity',
      label: 'Event.totalCapacity',
      binding: { kind: 'event_capacity' },
      sectionNumbers: ['01', '04'],
    },
    {
      key: 'capacity_monday',
      label: 'Monday room capacity',
      binding: { kind: 'capacity', day: 'monday' },
      sectionNumbers: ['02', '04'],
    },
    {
      key: 'capacity_tuesday',
      label: 'Tuesday room capacity',
      binding: { kind: 'capacity', day: 'tuesday' },
      sectionNumbers: ['01', '04'],
    },
    {
      key: 'ticket_revenue',
      label: 'Planned ticket revenue',
      binding: { kind: 'ticket_revenue' },
      sectionNumbers: ['01', '09'],
    },
    {
      key: 'comped_bodies',
      label: 'Comped / scholarship bodies',
      binding: { kind: 'comped_bodies' },
      sectionNumbers: ['09', '11'],
    },
    {
      key: 'headroom_tuesday',
      label: 'Tuesday keynote headroom',
      binding: { kind: 'headroom', day: 'tuesday' },
      sectionNumbers: ['01', '04'],
    },
  ];
}
