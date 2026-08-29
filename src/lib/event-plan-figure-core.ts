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

export type FigureUnavailableReason = 'no_matching_rooms';

export type ResolvedFigureValue = {
  value: number | null;
  unit: FigureUnit;
  /** Fail-closed: no active rooms match the binding's room-type set. */
  unavailableReason?: FigureUnavailableReason;
  /** Human-readable room-type set, e.g. "Keynote · main stage · breakout". */
  roomSetLabel?: string;
  /** Capacity sum used in headroom arithmetic (when available). */
  capacityValue?: number;
  /** Ticket quantity sum used in headroom arithmetic (when available). */
  ticketValue?: number;
};

export type FigureStaleState = 'ok' | 'stale' | 'unacked';

export const FIGURE_ACK_VALUE_MOVED = 'VALUE_MOVED' as const;
export const FIGURE_ACK_UNAVAILABLE = 'UNAVAILABLE' as const;
export type FigureAckFailureCode =
  | typeof FIGURE_ACK_VALUE_MOVED
  | typeof FIGURE_ACK_UNAVAILABLE;

export type FigureDependant = {
  kind: 'section' | 'task';
  id: string;
  label: string;
};

/** Additive card fields plumbed by the server; not on PlanFigureView's type. */
export type FigureCardExtras = {
  meta: string | null;
  unavailable: boolean;
  unavailableRoomSet: string | null;
};

const KEYNOTE_ROOM_TYPES = new Set(['KEYNOTE', 'MAIN_STAGE']);

const DAY_ROOM_TYPES: Record<Exclude<FigureDay, 'all'>, ReadonlySet<string>> = {
  sunday: new Set(['EXPO', 'NETWORKING', 'REGISTRATION']),
  monday: new Set(['WORKSHOP']),
  tuesday: new Set(['KEYNOTE', 'MAIN_STAGE', 'BREAKOUT']),
};

const DAY_LABELS: Record<Exclude<FigureDay, 'all'>, string> = {
  sunday: 'Sunday',
  monday: 'Monday',
  tuesday: 'Tuesday',
};

type RoomMatch = {
  rooms: RoomSnapshot[];
  types: ReadonlySet<string>;
  unavailable: boolean;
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

function matchRoomsByTypes(
  rooms: readonly RoomSnapshot[],
  types: ReadonlySet<string>
): RoomSnapshot[] {
  return rooms.filter(isUsableRoom).filter((r) => types.has(r.roomType));
}

/**
 * Day-bound room match. Empty match is fail-closed (unavailable), never
 * widened to every active room.
 */
function roomsForDay(
  rooms: readonly RoomSnapshot[],
  day: Exclude<FigureDay, 'all'>
): RoomMatch {
  const types = DAY_ROOM_TYPES[day];
  const matched = matchRoomsByTypes(rooms, types);
  if (matched.length === 0) {
    return { rooms: [], types, unavailable: true };
  }
  return { rooms: matched, types, unavailable: false };
}

/**
 * All-day / unbound headroom rooms (KEYNOTE + MAIN_STAGE). Empty match is
 * fail-closed, never widened to every active room.
 */
function keynoteRooms(rooms: readonly RoomSnapshot[]): RoomMatch {
  const types = KEYNOTE_ROOM_TYPES;
  const matched = matchRoomsByTypes(rooms, types);
  if (matched.length === 0) {
    return { rooms: [], types, unavailable: true };
  }
  return { rooms: matched, types, unavailable: false };
}

function allActiveRooms(rooms: readonly RoomSnapshot[]): RoomSnapshot[] {
  return rooms.filter(isUsableRoom);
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

function unavailableResult(types: ReadonlySet<string>): ResolvedFigureValue {
  return {
    value: null,
    unit: 'count',
    unavailableReason: 'no_matching_rooms',
    roomSetLabel: formatRoomSetLabel(types),
  };
}

/**
 * Resolve one binding against live Room / TicketType / Event snapshots.
 * `value` is null for `event_capacity` when Event.totalCapacity is unset,
 * and for capacity/headroom when the bound room-type set matches no
 * active rooms (fail-closed — never silently widened to every room).
 *
 * TicketType has no valid-days field, and capacity never day-filters
 * tickets. Day-bound headroom therefore subtracts all ticket quantities
 * from that day's room-type capacity — every ticket is treated as valid
 * for every day.
 */
export function resolveFigureBinding(
  binding: FigureBinding,
  input: FigureResolveInput
): ResolvedFigureValue {
  switch (binding.kind) {
    case 'capacity': {
      if (!binding.day || binding.day === 'all') {
        return {
          value: sumCapacity(allActiveRooms(input.rooms)),
          unit: 'count',
        };
      }
      const match = roomsForDay(input.rooms, binding.day);
      if (match.unavailable) return unavailableResult(match.types);
      return {
        value: sumCapacity(match.rooms),
        unit: 'count',
        roomSetLabel: formatRoomSetLabel(match.types),
      };
    }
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
      const match =
        binding.day && binding.day !== 'all'
          ? roomsForDay(input.rooms, binding.day)
          : keynoteRooms(input.rooms);
      if (match.unavailable) return unavailableResult(match.types);
      const cap = sumCapacity(match.rooms);
      const bodies = sumTicketQuantities(input.ticketTypes, () => true);
      return {
        value: cap - bodies,
        unit: 'count',
        roomSetLabel: formatRoomSetLabel(match.types),
        capacityValue: cap,
        ticketValue: bodies,
      };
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

export function figureIsUnavailable(resolved: ResolvedFigureValue): boolean {
  return resolved.unavailableReason === 'no_matching_rooms';
}

/**
 * Title-cases the first room-type and joins with middle dots so the
 * card meta matches the approved mockup ("Keynote · main stage · breakout").
 */
export function formatRoomSetLabel(types: ReadonlySet<string>): string {
  const labels = [...types].map((type) =>
    type.toLowerCase().replace(/_/g, ' ')
  );
  if (labels.length === 0) return '';
  const first = labels[0]!;
  labels[0] = first.charAt(0).toUpperCase() + first.slice(1);
  return labels.join(' · ');
}

export function figureDisplayLabel(
  binding: FigureBinding,
  storedLabel: string
): string {
  if (binding.kind === 'headroom' && binding.day && binding.day !== 'all') {
    return `Headroom \u2014 ${DAY_LABELS[binding.day]}`;
  }
  return storedLabel;
}

export function figureUnavailableHint(binding: FigureBinding): string | null {
  if (binding.kind !== 'headroom' && binding.kind !== 'capacity') return null;
  if (binding.day && binding.day !== 'all') {
    return `Configure ${DAY_LABELS[binding.day]} rooms, or rebind this figure to all days.`;
  }
  if (binding.kind === 'headroom') {
    return 'Configure keynote rooms, or rebind this figure to a specific day.';
  }
  return 'Configure rooms for this figure, or rebind it to a specific day.';
}

/**
 * Auditable meta line for the figure card. Headroom shows room-type set
 * plus cap − tickets arithmetic; unavailable figures show the configure hint.
 */
export function figureMetaLine(
  binding: FigureBinding,
  resolved: ResolvedFigureValue
): string | null {
  if (figureIsUnavailable(resolved)) {
    return figureUnavailableHint(binding);
  }
  if (binding.kind !== 'headroom') return null;
  if (
    resolved.roomSetLabel == null ||
    resolved.capacityValue == null ||
    resolved.ticketValue == null
  ) {
    return resolved.roomSetLabel ?? null;
  }
  const cap = formatFigureValue(resolved.capacityValue, 'count');
  const tickets = formatFigureValue(resolved.ticketValue, 'count');
  const ticketNoun =
    binding.day && binding.day !== 'all' ? 'day-valid tickets' : 'tickets';
  return `${resolved.roomSetLabel} \u2014 ${cap} cap \u2212 ${tickets} ${ticketNoun}`;
}

export function presentFigureCard(
  binding: FigureBinding,
  resolved: ResolvedFigureValue,
  storedLabel: string
): FigureCardExtras & { displayLabel: string; display: string } {
  const unavailable = figureIsUnavailable(resolved);
  return {
    displayLabel: figureDisplayLabel(binding, storedLabel),
    display: unavailable
      ? (resolved.roomSetLabel ?? 'Unavailable')
      : formatFigureValue(resolved.value, resolved.unit),
    meta: figureMetaLine(binding, resolved),
    unavailable,
    unavailableRoomSet: unavailable ? resolved.roomSetLabel ?? null : null,
  };
}

/**
 * A client-held "value changed while you were reviewing" rejection can
 * outlive the condition that produced it -- e.g. another operator removes
 * the last matching room, or the value moves again, between the rejection
 * and a later server refresh (round-2 review finding, #1642).
 *
 * Pure render-time derivation, deliberately not an effect: a rejection is
 * only coherent while the figure is available AND the server-provided
 * value still matches either what the operator originally saw (props not
 * yet refreshed) or the rejection's own live value (props refreshed to
 * it). Anything else means the world moved past the rejection -- show the
 * server truth (unavailable card, or the fresh flagged state) instead.
 */
export function effectiveFigureRejection<
  T extends { wasValue: number | null; liveValue: number | null },
>(
  figure: { unavailable?: boolean; value: number | null },
  storedRejection: T | undefined
): T | undefined {
  if (!storedRejection) return undefined;
  if (figure.unavailable) return undefined;
  if (
    figure.value !== storedRejection.liveValue &&
    figure.value !== storedRejection.wasValue
  ) {
    return undefined;
  }
  return storedRejection;
}

/**
 * Drop stored rejections that `effectiveFigureRejection` would hide.
 * Gating at render is not enough: if the value later cycles back to
 * `wasValue`/`liveValue` (room deactivated, then reactivated at the old
 * capacity), a suppressed-but-retained entry would resurrect. Same
 * object identity when nothing expired, so a render-time setState can
 * terminate.
 */
export function withoutExpiredFigureRejections<
  F extends { id: string; unavailable?: boolean; value: number | null },
  T extends { wasValue: number | null; liveValue: number | null },
>(figures: readonly F[], rejections: Record<string, T>): Record<string, T> {
  let changed = false;
  const next = { ...rejections };
  for (const figure of figures) {
    const stored = next[figure.id];
    if (
      stored !== undefined &&
      effectiveFigureRejection(
        { unavailable: Boolean(figure.unavailable), value: figure.value },
        stored
      ) === undefined
    ) {
      delete next[figure.id];
      changed = true;
    }
  }
  return changed ? next : rejections;
}

/**
 * A bound figure whose underlying data changed since last acknowledgement
 * is `stale`. Never-acknowledged figures are `unacked` so they are not
 * silently treated as current. Equal values are `ok`.
 *
 * An unavailable figure (no matching rooms) has no live value: it is
 * never `ok`, even when `current` and `acknowledged` are both null, and
 * never throws on null.
 */
export function figureStaleState(
  current: number | null,
  acknowledged: number | null | undefined,
  flags?: { unavailable?: boolean }
): FigureStaleState {
  if (flags?.unavailable) {
    return acknowledged === undefined || acknowledged === null
      ? 'unacked'
      : 'stale';
  }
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
