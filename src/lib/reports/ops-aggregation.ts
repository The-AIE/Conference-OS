/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure ops-report aggregation for issue #459 (no-shows, check-in flow,
 * special-needs roster). No Prisma / server imports — unit-testable.
 */

import type { ReportRow } from "./types";

// ---------------------------------------------------------------------------
// No-shows
// ---------------------------------------------------------------------------

export type TicketKind = "Attendee" | "Vendor" | "Virtual";

export interface NoShowTicketInput {
  id: string;
  name: string;
  isVendor: boolean | null;
  isVirtual: boolean;
}

export function ticketKind(ticket: {
  isVendor: boolean | null;
  isVirtual: boolean;
}): TicketKind {
  if (ticket.isVendor === true) return "Vendor";
  if (ticket.isVirtual) return "Virtual";
  return "Attendee";
}

/**
 * Build no-show rows from ticket types + registration / no-show counts.
 * Rate is an integer percent string (e.g. "17%"); 0% when registered is 0.
 */
export function buildNoShowRows(
  tickets: NoShowTicketInput[],
  registeredByTicket: Map<string, number>,
  noShowsByTicket: Map<string, number>,
  kindFilter?: string
): ReportRow[] {
  const rows: ReportRow[] = tickets.map((ticket) => {
    const registered = registeredByTicket.get(ticket.id) ?? 0;
    const noShows = noShowsByTicket.get(ticket.id) ?? 0;
    const kind = ticketKind(ticket);
    const rate =
      registered > 0 ? Math.round((noShows / registered) * 100) : 0;
    return {
      __rowId: ticket.id,
      class: ticket.name,
      kind,
      registered,
      noShows,
      noShowRate: `${rate}%`,
    };
  });

  return kindFilter ? rows.filter((row) => row.kind === kindFilter) : rows;
}

// ---------------------------------------------------------------------------
// Check-in flow (15-minute buckets in event timezone)
// ---------------------------------------------------------------------------

/** Floor a local wall-clock minute to a 15-minute bucket (0, 15, 30, 45). */
export function floorToQuarter(minute: number): number {
  return Math.floor(minute / 15) * 15;
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

/**
 * Local calendar day + 15-minute bucket label for a UTC instant in `timezone`.
 * Day is ISO YYYY-MM-DD; bucket is "HH:MM–HH:MM" (end exclusive in clock terms).
 */
export function localCheckInBucket(
  date: Date,
  timezone: string
): { day: string; bucket: string; sortKey: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";

  const year = get("year");
  const month = get("month");
  const dayNum = get("day");
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const startMinute = floorToQuarter(minute);
  const endMinute = startMinute + 15;
  const endHour = endMinute === 60 ? hour + 1 : hour;
  const endMin = endMinute === 60 ? 0 : endMinute;

  const day = `${year}-${month}-${dayNum}`;
  const bucket = `${pad2(hour)}:${pad2(startMinute)}–${pad2(endHour % 24)}:${pad2(endMin)}`;
  const sortKey = `${day}T${pad2(hour)}:${pad2(startMinute)}`;
  return { day, bucket, sortKey };
}

export interface CheckInTimestamp {
  id: string;
  checkInAt: Date;
}

/**
 * Aggregate check-ins into ordered 15-minute buckets with a running cumulative.
 * Optional `dayFilter` (YYYY-MM-DD in event timezone) keeps a single day.
 */
export function buildCheckInFlowRows(
  checkIns: CheckInTimestamp[],
  timezone: string,
  dayFilter?: string
): ReportRow[] {
  const counts = new Map<
    string,
    { day: string; bucket: string; sortKey: string; checkIns: number }
  >();

  for (const registration of checkIns) {
    const { day, bucket, sortKey } = localCheckInBucket(
      registration.checkInAt,
      timezone
    );
    if (dayFilter && day !== dayFilter) continue;
    const existing = counts.get(sortKey);
    if (existing) {
      existing.checkIns += 1;
    } else {
      counts.set(sortKey, { day, bucket, sortKey, checkIns: 1 });
    }
  }

  const ordered = Array.from(counts.values()).sort((a, b) =>
    a.sortKey.localeCompare(b.sortKey)
  );

  let cumulative = 0;
  return ordered.map((entry) => {
    cumulative += entry.checkIns;
    return {
      __rowId: entry.sortKey,
      day: entry.day,
      bucket: entry.bucket,
      checkIns: entry.checkIns,
      cumulative,
    };
  });
}

// ---------------------------------------------------------------------------
// Special-needs roster (dietary / accessibility / t-shirt answers)
// ---------------------------------------------------------------------------

export type NeedCategory = "Dietary" | "Accessibility" | "T-shirt";

const DIETARY =
  /\b(diet|dietary|meal|food|allerg|vegan|vegetarian|kosher|halal|gluten|lactose)\b/i;
const ACCESSIBILITY =
  /\b(accessib|ada\b|wheelchair|mobility|asl|accommodat|assistive|service\s*animal|hearing|vision)\b/i;
const TSHIRT = /\b(t[-\s]?shirt|shirt\s*size|apparel|clothing\s*size)\b/i;

/** Classify a registration-question label into a special-needs category. */
export function categorizeSpecialNeedsQuestion(
  label: string
): NeedCategory | null {
  if (DIETARY.test(label)) return "Dietary";
  if (ACCESSIBILITY.test(label)) return "Accessibility";
  if (TSHIRT.test(label)) return "T-shirt";
  return null;
}

export function formatSpecialNeedsAnswer(value: unknown): string {
  if (Array.isArray(value)) return value.join("; ");
  if (value == null) return "";
  return String(value).trim();
}

export interface SpecialNeedsAnswerInput {
  id: string;
  value: unknown;
  questionLabel: string;
  firstName: string;
  lastName: string;
  email: string;
  ticketTypeName: string;
}

/**
 * Map registration custom answers into special-needs detail rows.
 * Empty answers and unmatched question labels are dropped.
 */
export function buildSpecialNeedsRows(
  answers: SpecialNeedsAnswerInput[],
  categoryFilter?: NeedCategory
): ReportRow[] {
  const rows: ReportRow[] = [];

  for (const answer of answers) {
    const category = categorizeSpecialNeedsQuestion(answer.questionLabel);
    if (!category) continue;
    if (categoryFilter && category !== categoryFilter) continue;
    const formatted = formatSpecialNeedsAnswer(answer.value);
    if (!formatted) continue;
    rows.push({
      __rowId: answer.id,
      firstName: answer.firstName,
      lastName: answer.lastName,
      email: answer.email,
      ticketType: answer.ticketTypeName,
      category,
      question: answer.questionLabel,
      answer: formatted,
    });
  }

  return rows;
}
