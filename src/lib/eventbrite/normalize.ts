/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Phase 2: normalize EventBrite attendee payloads into ConferenceOS drafts.
 *
 * Pure functions — no DB, no network. Safe to unit-test with fixtures.
 */

import type {
  EventbriteAnswer,
  EventbriteAttendee,
  EventbriteOrder,
  NormalizedAnswer,
  NormalizedEventbriteAttendee,
} from "./types";

/** Lowercase + trim email; empty becomes "". */
export function normalizeEmail(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

/**
 * Split a display name when first/last are missing.
 * "Ada Lovelace" → { firstName: "Ada", lastName: "Lovelace" }
 * "Cher" → { firstName: "Cher", lastName: "" }
 */
export function splitDisplayName(name: string | null | undefined): {
  firstName: string;
  lastName: string;
} {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return { firstName: "", lastName: "" };
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

export function pickBarcode(
  attendee: EventbriteAttendee,
): string | null {
  const barcodes = attendee.barcodes ?? [];
  for (const row of barcodes) {
    const code = row.barcode?.trim();
    if (code) return code;
  }
  return null;
}

/**
 * Map EventBrite question answers into normalized answer drafts.
 * Labels come from the answer's `question` text (API common shape).
 */
export function normalizeAnswers(
  answers: EventbriteAnswer[] | null | undefined,
): NormalizedAnswer[] {
  if (!answers?.length) return [];
  const out: NormalizedAnswer[] = [];
  for (const row of answers) {
    const label = (row.question ?? "").trim();
    if (!label && row.answer == null) continue;
    out.push({
      questionLabel: label || `question:${row.question_id ?? "unknown"}`,
      questionId: row.question_id ?? null,
      value: row.answer ?? null,
    });
  }
  return out;
}

/**
 * Prefer attendee-level gross; fall back to order gross when provided.
 * EventBrite `value` is already minor units (cents).
 */
export function resolvePaidAmountCents(
  attendee: EventbriteAttendee,
  order?: EventbriteOrder | null,
): number | null {
  const fromAttendee = attendee.costs?.gross?.value;
  if (typeof fromAttendee === "number" && Number.isFinite(fromAttendee)) {
    return Math.round(fromAttendee);
  }
  const fromOrder = order?.costs?.gross?.value;
  if (typeof fromOrder === "number" && Number.isFinite(fromOrder)) {
    return Math.round(fromOrder);
  }
  return null;
}

/**
 * Normalize one EventBrite attendee. Returns null when email is missing
 * (cannot create a Registration without an email).
 */
export function normalizeAttendee(
  attendee: EventbriteAttendee,
  order?: EventbriteOrder | null,
  options?: { checkInAt?: Date | null },
): NormalizedEventbriteAttendee | null {
  const profile = attendee.profile ?? {};
  const email = normalizeEmail(profile.email);
  if (!email) return null;

  let firstName = (profile.first_name ?? "").trim();
  let lastName = (profile.last_name ?? "").trim();
  if (!firstName && !lastName) {
    const split = splitDisplayName(profile.name);
    firstName = split.firstName;
    lastName = split.lastName;
  }
  if (!firstName) firstName = email.split("@")[0] || "Attendee";
  if (!lastName) lastName = "(imported)";

  const checkedIn = Boolean(attendee.checked_in);
  const checkInAt =
    options?.checkInAt !== undefined
      ? options.checkInAt
      : checkedIn
        ? attendee.changed
          ? new Date(attendee.changed)
          : new Date()
        : null;

  return {
    eventbriteAttendeeId: String(attendee.id),
    eventbriteOrderId: attendee.order_id ? String(attendee.order_id) : null,
    eventbriteBarcode: pickBarcode(attendee),
    eventbriteTicketClassId: attendee.ticket_class_id
      ? String(attendee.ticket_class_id)
      : null,
    ticketClassName: attendee.ticket_class_name?.trim() || null,
    email,
    firstName,
    lastName,
    organization: profile.company?.trim() || null,
    jobTitle: profile.job_title?.trim() || null,
    phone: profile.cell_phone?.trim() || null,
    checkedIn,
    checkInAt:
      checkInAt && !Number.isNaN(checkInAt.getTime()) ? checkInAt : null,
    cancelled: Boolean(attendee.cancelled),
    refunded: Boolean(attendee.refunded),
    paidAmountCents: resolvePaidAmountCents(attendee, order),
    answers: normalizeAnswers(attendee.answers),
  };
}

export function normalizeAttendees(
  attendees: EventbriteAttendee[],
  ordersById?: Map<string, EventbriteOrder>,
): {
  normalized: NormalizedEventbriteAttendee[];
  skippedMissingEmail: number;
} {
  const normalized: NormalizedEventbriteAttendee[] = [];
  let skippedMissingEmail = 0;
  for (const attendee of attendees) {
    const orderId = attendee.order_id ? String(attendee.order_id) : null;
    const order =
      orderId && ordersById ? (ordersById.get(orderId) ?? null) : null;
    const row = normalizeAttendee(attendee, order);
    if (!row) {
      skippedMissingEmail += 1;
      continue;
    }
    normalized.push(row);
  }
  return { normalized, skippedMissingEmail };
}

/**
 * Map ticket_class_id → TicketType id using an operator-supplied lookup.
 * Prefer exact eventbriteTicketClassId match; fall back to case-insensitive name.
 */
export function resolveTicketTypeId(
  attendee: NormalizedEventbriteAttendee,
  ticketTypes: ReadonlyArray<{
    id: string;
    name: string;
    eventbriteTicketClassId: string | null;
  }>,
): string | null {
  if (attendee.eventbriteTicketClassId) {
    const byExternal = ticketTypes.find(
      (t) => t.eventbriteTicketClassId === attendee.eventbriteTicketClassId,
    );
    if (byExternal) return byExternal.id;
  }
  if (attendee.ticketClassName) {
    const want = attendee.ticketClassName.trim().toLowerCase();
    const byName = ticketTypes.find((t) => t.name.trim().toLowerCase() === want);
    if (byName) return byName.id;
  }
  return null;
}

/** Map RegistrationQuestion by label (case-insensitive trim). */
export function resolveQuestionId(
  label: string,
  questions: ReadonlyArray<{ id: string; label: string }>,
): string | null {
  const want = label.trim().toLowerCase();
  if (!want) return null;
  const hit = questions.find((q) => q.label.trim().toLowerCase() === want);
  return hit?.id ?? null;
}
