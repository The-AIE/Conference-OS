/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pure shaping for the sponsor-portal "Your passes & benefits" panel.
 * Kept free of Prisma so unit tests can assert derived pass-status counts
 * without a database. Private data only — never import from the public booth.
 */

export type CompTicketStatusValue =
  | "ALLOCATED"
  | "SENT"
  | "CLAIMED"
  | "REVOKED";

export type CompPassTicketInput = {
  id: string;
  status: CompTicketStatusValue | string;
  claimedByRegistrationId: string | null;
  ticketTypeId: string | null;
};

/**
 * The only attendee facts a partner may see for a pass they issued:
 * the claimant's name and their registration state. Never email, phone,
 * organization, QR code or registration id.
 */
export type CompPassRegistrationFacts = {
  name: string;
  status: string;
  checkInAt: Date | null;
};

/**
 * Partner-facing state of one non-revoked pass.
 * - unclaimed: link generated (ALLOCATED / SENT), nobody registered yet
 * - claimed: registered (CLAIMED), not checked in at the venue
 * - checked_in: the linked registration is CHECKED_IN with a check-in time
 * - cancelled: claimed, but that registration was cancelled since
 */
export type CompPassPartnerStatus =
  | "unclaimed"
  | "claimed"
  | "checked_in"
  | "cancelled";

/**
 * Exactly what the client receives per pass. `id` is the partner's own
 * SponsorCompTicket handle (needed for revoke), not attendee data.
 */
export type CompPassDisplayRow = {
  id: string;
  ticketTypeName: string | null;
  partnerStatus: CompPassPartnerStatus;
  /** Claimant's name; null while unclaimed or when the registration is gone. */
  attendeeName: string | null;
  /** ISO check-in time; null unless partnerStatus is "checked_in". */
  checkInAt: string | null;
  /** Check-in time in the event's timezone, e.g. "Apr 16, 9:42 AM EDT". */
  checkInLabel: string | null;
  /** Open link the partner may still revoke. */
  canRevoke: boolean;
};

export type CompPassesPanel = {
  /** Recognized, non-revoked passes shown in `rows`; unknown statuses are excluded. */
  issued: number;
  /** Registered passes, including those already checked in (cancelled excluded). */
  claimed: number;
  /** Passes whose attendee checked in at the venue. */
  checkedIn: number;
  /** Claimed, then the registration was cancelled. */
  cancelled: number;
  /** Open links (ALLOCATED / SENT). */
  unclaimed: number;
  /** REVOKED passes — not listed, excluded from every count above. */
  revoked: number;
  /** Rows with an unrecognised lifecycle status — dropped (fail closed). */
  unknown: number;
  /** "No passes issued yet" or "Issued N · Claimed N · Checked in N". */
  summaryLabel: string;
  rows: CompPassDisplayRow[];
};

function formatCheckInTime(date: Date, timeZone: string): string {
  const opts: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  try {
    return new Intl.DateTimeFormat("en-US", { ...opts, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...opts, timeZone: "UTC" }).format(date);
  }
}

/**
 * Derive the partner-facing state. Precedence: open link → unclaimed;
 * CLAIMED + cancelled registration → cancelled; CLAIMED + CHECKED_IN with a
 * check-in time → checked_in; any other CLAIMED (incl. an unresolved
 * registration) → claimed.
 */
const KNOWN_LIVE_STATUSES: ReadonlySet<string> = new Set([
  "ALLOCATED",
  "SENT",
  "CLAIMED",
]);

export function partnerStatusFor(
  lifecycleStatus: string,
  registration: CompPassRegistrationFacts | undefined
): CompPassPartnerStatus {
  if (lifecycleStatus !== "CLAIMED") return "unclaimed";
  if (!registration) return "claimed";
  if (registration.status === "CANCELLED") return "cancelled";
  if (registration.status === "CHECKED_IN" && registration.checkInAt) {
    return "checked_in";
  }
  return "claimed";
}

export function compPassesSummaryLabel(counts: {
  issued: number;
  claimed: number;
  checkedIn: number;
}): string {
  if (counts.issued === 0) return "No passes issued yet";
  return `Issued ${counts.issued} · Claimed ${counts.claimed} · Checked in ${counts.checkedIn}`;
}

/**
 * Shape raw SponsorCompTicket rows for the gated partner dashboard.
 *
 * `registrations` must already be scoped to this EventSponsor's claimed
 * registrations within its own event (the page does that). Only name,
 * registration status and check-in time are read from it. The returned row
 * contains the sponsor's pass handle, ticket type name, derived partner state,
 * attendee name, derived check-in display values and revoke capability.
 */
export function shapeCompPasses(
  tickets: CompPassTicketInput[],
  registrations: ReadonlyMap<string, CompPassRegistrationFacts> = new Map(),
  ticketTypeNames: ReadonlyMap<string, string> = new Map(),
  opts: { timeZone?: string } = {}
): CompPassesPanel {
  const timeZone = opts.timeZone || "UTC";
  const rows: CompPassDisplayRow[] = [];
  let revoked = 0;
  let unclaimed = 0;
  let claimed = 0;
  let checkedIn = 0;
  let cancelled = 0;
  let unknown = 0;

  for (const t of tickets) {
    if (t.status === "REVOKED") {
      revoked += 1;
      continue;
    }
    // Fail closed: a lifecycle state this code does not know is never shown
    // to the partner (and never mistaken for an open link).
    if (!KNOWN_LIVE_STATUSES.has(t.status)) {
      unknown += 1;
      continue;
    }
    const registration = t.claimedByRegistrationId
      ? registrations.get(t.claimedByRegistrationId)
      : undefined;
    const partnerStatus = partnerStatusFor(t.status, registration);
    const checkInDate =
      partnerStatus === "checked_in" ? registration?.checkInAt ?? null : null;

    if (partnerStatus === "unclaimed") unclaimed += 1;
    else if (partnerStatus === "cancelled") cancelled += 1;
    else {
      claimed += 1;
      if (partnerStatus === "checked_in") checkedIn += 1;
    }

    rows.push({
      id: t.id,
      ticketTypeName: t.ticketTypeId
        ? ticketTypeNames.get(t.ticketTypeId) ?? null
        : null,
      partnerStatus,
      attendeeName:
        partnerStatus === "unclaimed" ? null : registration?.name.trim() || null,
      checkInAt: checkInDate ? checkInDate.toISOString() : null,
      checkInLabel: checkInDate ? formatCheckInTime(checkInDate, timeZone) : null,
      canRevoke: t.status === "ALLOCATED" || t.status === "SENT",
    });
  }

  const issued = rows.length;
  return {
    issued,
    claimed,
    checkedIn,
    cancelled,
    unclaimed,
    revoked,
    unknown,
    summaryLabel: compPassesSummaryLabel({ issued, claimed, checkedIn }),
    rows,
  };
}

/**
 * Shape claimed benefits for the private panel summary.
 * Pure — takes already-computed effective benefits + completed status map.
 */
export type ClaimedBenefitsPanel = {
  done: number;
  total: number;
  summaryLabel: string;
  claimed: Array<{ id: string; name: string; quantity: number | null }>;
  remaining: Array<{ id: string; name: string; quantity: number | null }>;
};

export function shapeClaimedBenefits(
  benefits: Array<{ id: string; name: string; quantity: number | null }>,
  completedByBenefitId: ReadonlyMap<string, boolean>
): ClaimedBenefitsPanel {
  const claimed: ClaimedBenefitsPanel["claimed"] = [];
  const remaining: ClaimedBenefitsPanel["remaining"] = [];
  for (const b of benefits) {
    const entry = { id: b.id, name: b.name, quantity: b.quantity };
    if (completedByBenefitId.get(b.id)) {
      claimed.push(entry);
    } else {
      remaining.push(entry);
    }
  }
  const done = claimed.length;
  const total = benefits.length;
  return {
    done,
    total,
    summaryLabel: total === 0 ? "No benefits listed" : `${done}/${total} benefits claimed`,
    claimed,
    remaining,
  };
}
