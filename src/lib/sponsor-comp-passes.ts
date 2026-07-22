/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure shaping for the sponsor-portal "Your passes & benefits" panel.
 * Kept free of Prisma so unit tests can assert claimed/allocated counts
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
  claimedByEmail: string | null;
  claimedByRegistrationId: string | null;
  ticketTypeId: string | null;
};

export type CompPassDisplayRow = {
  id: string;
  status: CompTicketStatusValue | string;
  claimedByEmail: string | null;
  claimedByRegistrationId: string | null;
  /** "First Last" from Registration when claimedByRegistrationId resolves. */
  claimedAttendeeName: string | null;
  ticketTypeId: string | null;
  ticketTypeName: string | null;
  /** True when the pass has been claimed by an attendee. */
  isClaimed: boolean;
};

export type CompPassesPanel = {
  /** All non-revoked passes count as inventory (Y in "X of Y claimed"). */
  total: number;
  /** Passes with status CLAIMED. */
  claimed: number;
  /** Passes still open (ALLOCATED or SENT). */
  allocated: number;
  /** REVOKED passes — shown separately, excluded from total. */
  revoked: number;
  /** Human summary: "X of Y passes claimed". */
  summaryLabel: string;
  rows: CompPassDisplayRow[];
};

function isClaimedStatus(status: string): boolean {
  return status === "CLAIMED";
}

function isRevokedStatus(status: string): boolean {
  return status === "REVOKED";
}

function isOpenStatus(status: string): boolean {
  return status === "ALLOCATED" || status === "SENT";
}

/**
 * Shape raw SponsorCompTicket rows (+ optional registration / ticket-type
 * name maps) into a panel view model for the gated sponsor dashboard.
 */
export function shapeCompPasses(
  tickets: CompPassTicketInput[],
  registrationNames: ReadonlyMap<string, string> = new Map(),
  ticketTypeNames: ReadonlyMap<string, string> = new Map()
): CompPassesPanel {
  const rows: CompPassDisplayRow[] = tickets.map((t) => {
    const attendeeName = t.claimedByRegistrationId
      ? registrationNames.get(t.claimedByRegistrationId) ?? null
      : null;
    return {
      id: t.id,
      status: t.status,
      claimedByEmail: t.claimedByEmail,
      claimedByRegistrationId: t.claimedByRegistrationId,
      claimedAttendeeName: attendeeName,
      ticketTypeId: t.ticketTypeId,
      ticketTypeName: t.ticketTypeId
        ? ticketTypeNames.get(t.ticketTypeId) ?? null
        : null,
      // Counts use status only so ALLOCATED rows with stale email fields stay open.
      isClaimed: isClaimedStatus(t.status),
    };
  });

  let claimed = 0;
  let allocated = 0;
  let revoked = 0;
  for (const row of rows) {
    if (isRevokedStatus(row.status)) {
      revoked += 1;
    } else if (row.isClaimed) {
      claimed += 1;
    } else if (isOpenStatus(row.status)) {
      allocated += 1;
    } else {
      // Unknown status — count toward inventory, not claimed.
      allocated += 1;
    }
  }

  const total = claimed + allocated;
  const summaryLabel =
    total === 0
      ? "No passes allocated yet"
      : `${claimed} of ${total} pass${total === 1 ? "" : "es"} claimed`;

  return {
    total,
    claimed,
    allocated,
    revoked,
    summaryLabel,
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
