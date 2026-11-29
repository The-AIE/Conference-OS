/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  shapeClaimedBenefits,
  shapeCompPasses,
  type CompPassRegistrationFacts,
  type CompPassTicketInput,
} from "@/lib/sponsor-comp-passes";

function ticket(
  partial: Partial<CompPassTicketInput> & Pick<CompPassTicketInput, "id" | "status">
): CompPassTicketInput {
  return {
    claimedByRegistrationId: null,
    ticketTypeId: null,
    ...partial,
  };
}

function reg(
  name: string,
  status: string,
  checkInAt: Date | null = null
): CompPassRegistrationFacts {
  return { name, status, checkInAt };
}

describe("shapeCompPasses", () => {
  it("returns empty summary when no passes are issued", () => {
    const panel = shapeCompPasses([]);
    expect(panel.issued).toBe(0);
    expect(panel.claimed).toBe(0);
    expect(panel.checkedIn).toBe(0);
    expect(panel.unclaimed).toBe(0);
    expect(panel.revoked).toBe(0);
    expect(panel.unknown).toBe(0);
    expect(panel.summaryLabel).toBe("No passes issued yet");
    expect(panel.rows).toEqual([]);
  });

  it("counts issued / claimed / checked in and builds the summary line", () => {
    const panel = shapeCompPasses(
      [
        ticket({ id: "1", status: "ALLOCATED" }),
        ticket({ id: "2", status: "SENT" }),
        ticket({ id: "3", status: "CLAIMED", claimedByRegistrationId: "reg-1" }),
        ticket({ id: "4", status: "CLAIMED", claimedByRegistrationId: "reg-2" }),
      ],
      new Map([
        ["reg-1", reg("Ada Lovelace", "CONFIRMED")],
        ["reg-2", reg("Grace Hopper", "CHECKED_IN", new Date("2027-04-16T13:42:00Z"))],
      ])
    );

    expect(panel.issued).toBe(4);
    expect(panel.claimed).toBe(2);
    expect(panel.checkedIn).toBe(1);
    expect(panel.unclaimed).toBe(2);
    expect(panel.revoked).toBe(0);
    expect(panel.summaryLabel).toBe("Issued 4 · Claimed 2 · Checked in 1");
    expect(panel.rows.map((r) => r.partnerStatus)).toEqual([
      "unclaimed",
      "unclaimed",
      "claimed",
      "checked_in",
    ]);
  });

  it("excludes REVOKED from rows and every count", () => {
    const panel = shapeCompPasses(
      [
        ticket({ id: "1", status: "CLAIMED", claimedByRegistrationId: "reg-1" }),
        ticket({ id: "2", status: "REVOKED" }),
        ticket({ id: "3", status: "SENT" }),
      ],
      new Map([["reg-1", reg("Ada Lovelace", "CONFIRMED")]])
    );

    expect(panel.issued).toBe(2);
    expect(panel.claimed).toBe(1);
    expect(panel.unclaimed).toBe(1);
    expect(panel.revoked).toBe(1);
    expect(panel.rows.map((r) => r.id)).toEqual(["1", "3"]);
    expect(panel.summaryLabel).toBe("Issued 2 · Claimed 1 · Checked in 0");
  });

  it("resolves attendee name and ticket type from lookup maps", () => {
    const panel = shapeCompPasses(
      [
        ticket({
          id: "1",
          status: "CLAIMED",
          claimedByRegistrationId: "reg-1",
          ticketTypeId: "tt-1",
        }),
        ticket({ id: "2", status: "ALLOCATED", ticketTypeId: "tt-1" }),
      ],
      new Map([["reg-1", reg("Ada Lovelace", "CONFIRMED")]]),
      new Map([["tt-1", "Sponsor Pass"]])
    );

    expect(panel.rows[0].attendeeName).toBe("Ada Lovelace");
    expect(panel.rows[0].ticketTypeName).toBe("Sponsor Pass");
    expect(panel.rows[0].canRevoke).toBe(false);
    expect(panel.rows[1].attendeeName).toBeNull();
    expect(panel.rows[1].ticketTypeName).toBe("Sponsor Pass");
    expect(panel.rows[1].canRevoke).toBe(true);
  });

  it("shows checked in with the check-in time in the event timezone", () => {
    const at = new Date("2027-04-16T13:42:00Z");
    const panel = shapeCompPasses(
      [ticket({ id: "1", status: "CLAIMED", claimedByRegistrationId: "reg-1" })],
      new Map([["reg-1", reg("Grace Hopper", "CHECKED_IN", at)]]),
      new Map(),
      { timeZone: "America/New_York" }
    );
    expect(panel.rows[0].partnerStatus).toBe("checked_in");
    expect(panel.rows[0].checkInAt).toBe("2027-04-16T13:42:00.000Z");
    expect(panel.rows[0].checkInLabel).toBe("Apr 16, 9:42 AM EDT");
  });

  it("treats an undone check-in (CONFIRMED, checkInAt null) as claimed, not checked in", () => {
    const panel = shapeCompPasses(
      [ticket({ id: "1", status: "CLAIMED", claimedByRegistrationId: "reg-1" })],
      new Map([["reg-1", reg("Grace Hopper", "CONFIRMED", null)]])
    );
    expect(panel.rows[0].partnerStatus).toBe("claimed");
    expect(panel.rows[0].checkInAt).toBeNull();
    expect(panel.rows[0].checkInLabel).toBeNull();
    expect(panel.checkedIn).toBe(0);
  });

  it("does not count CHECKED_IN without a check-in time as checked in", () => {
    const panel = shapeCompPasses(
      [ticket({ id: "1", status: "CLAIMED", claimedByRegistrationId: "reg-1" })],
      new Map([["reg-1", reg("Grace Hopper", "CHECKED_IN", null)]])
    );
    expect(panel.rows[0].partnerStatus).toBe("claimed");
    expect(panel.checkedIn).toBe(0);
    expect(panel.claimed).toBe(1);
  });

  it("marks a claimed pass whose registration was cancelled, and counts it as neither claimed nor checked in", () => {
    const panel = shapeCompPasses(
      [ticket({ id: "1", status: "CLAIMED", claimedByRegistrationId: "reg-1" })],
      new Map([["reg-1", reg("Grace Hopper", "CANCELLED")]])
    );
    expect(panel.rows[0].partnerStatus).toBe("cancelled");
    expect(panel.cancelled).toBe(1);
    expect(panel.claimed).toBe(0);
    expect(panel.checkedIn).toBe(0);
    expect(panel.summaryLabel).toBe("Issued 1 · Claimed 0 · Checked in 0");
  });

  it("shows an unresolved registration (other event / deleted) as claimed with no name", () => {
    const panel = shapeCompPasses(
      [ticket({ id: "1", status: "CLAIMED", claimedByRegistrationId: "reg-gone" })],
      new Map()
    );
    expect(panel.rows[0].partnerStatus).toBe("claimed");
    expect(panel.rows[0].attendeeName).toBeNull();
    expect(panel.claimed).toBe(1);
  });

  it("does not treat ALLOCATED rows as claimed even if a registration id is present", () => {
    const panel = shapeCompPasses(
      [ticket({ id: "1", status: "ALLOCATED", claimedByRegistrationId: "reg-1" })],
      new Map([["reg-1", reg("Ada Lovelace", "CHECKED_IN", new Date())]])
    );
    expect(panel.claimed).toBe(0);
    expect(panel.unclaimed).toBe(1);
    expect(panel.rows[0].partnerStatus).toBe("unclaimed");
    expect(panel.rows[0].attendeeName).toBeNull();
  });

  it("fails closed on an unknown lifecycle status: dropped, never shown as unclaimed", () => {
    const panel = shapeCompPasses([
      ticket({ id: "1", status: "MYSTERY", claimedByRegistrationId: "reg-1" }),
      ticket({ id: "2", status: "SENT" }),
    ]);
    expect(panel.rows.map((r) => r.id)).toEqual(["2"]);
    expect(panel.unknown).toBe(1);
    expect(panel.issued).toBe(1);
    expect(panel.unclaimed).toBe(1);
  });

  it("exposes only name + status to the partner: no email, registration id or other attendee fields", () => {
    const panel = shapeCompPasses(
      [
        ticket({
          id: "1",
          status: "CLAIMED",
          claimedByRegistrationId: "reg-1",
          ticketTypeId: "tt-1",
        }),
      ],
      new Map([
        [
          "reg-1",
          // Extra fields a careless caller might pass must not leak through.
          {
            ...reg("Grace Hopper", "CHECKED_IN", new Date("2027-04-16T13:42:00Z")),
            email: "grace@example.com",
            phone: "+15555550100",
            qrCode: "QR-SECRET",
          } as CompPassRegistrationFacts,
        ],
      ]),
      new Map([["tt-1", "Community Pass"]])
    );

    expect(Object.keys(panel.rows[0]).sort()).toEqual(
      [
        "attendeeName",
        "canRevoke",
        "checkInAt",
        "checkInLabel",
        "id",
        "lifecycleStatus",
        "partnerStatus",
        "ticketTypeName",
      ].sort()
    );
    const serialized = JSON.stringify(panel);
    expect(serialized).not.toContain("grace@example.com");
    expect(serialized).not.toContain("+15555550100");
    expect(serialized).not.toContain("QR-SECRET");
    expect(serialized).not.toContain("reg-1");
    expect(serialized).not.toContain("tt-1");
  });
});

describe("shapeClaimedBenefits", () => {
  it("splits claimed vs remaining and formats done/total", () => {
    const panel = shapeClaimedBenefits(
      [
        { id: "b1", name: "Logo on site", quantity: null },
        { id: "b2", name: "Email mailing", quantity: 2 },
        { id: "b3", name: "Booth space", quantity: 1 },
      ],
      new Map([
        ["b1", true],
        ["b2", false],
        ["b3", true],
      ])
    );

    expect(panel.done).toBe(2);
    expect(panel.total).toBe(3);
    expect(panel.summaryLabel).toBe("2/3 benefits claimed");
    expect(panel.claimed.map((b) => b.id)).toEqual(["b1", "b3"]);
    expect(panel.remaining.map((b) => b.id)).toEqual(["b2"]);
  });

  it("handles empty benefits list", () => {
    const panel = shapeClaimedBenefits([], new Map());
    expect(panel.done).toBe(0);
    expect(panel.total).toBe(0);
    expect(panel.summaryLabel).toBe("No benefits listed");
  });
});
