/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  shapeClaimedBenefits,
  shapeCompPasses,
  type CompPassTicketInput,
} from "@/lib/sponsor-comp-passes";

function ticket(
  partial: Partial<CompPassTicketInput> & Pick<CompPassTicketInput, "id" | "status">
): CompPassTicketInput {
  return {
    claimedByEmail: null,
    claimedByRegistrationId: null,
    ticketTypeId: null,
    ...partial,
  };
}

describe("shapeCompPasses", () => {
  it("returns empty summary when no passes are allocated", () => {
    const panel = shapeCompPasses([]);
    expect(panel.total).toBe(0);
    expect(panel.claimed).toBe(0);
    expect(panel.allocated).toBe(0);
    expect(panel.revoked).toBe(0);
    expect(panel.summaryLabel).toBe("No passes allocated yet");
    expect(panel.rows).toEqual([]);
  });

  it("counts claimed vs allocated and builds X of Y summary", () => {
    const panel = shapeCompPasses([
      ticket({ id: "1", status: "ALLOCATED" }),
      ticket({ id: "2", status: "SENT" }),
      ticket({
        id: "3",
        status: "CLAIMED",
        claimedByEmail: "ada@example.com",
        claimedByRegistrationId: "reg-1",
      }),
      ticket({
        id: "4",
        status: "CLAIMED",
        claimedByEmail: "grace@example.com",
      }),
    ]);

    expect(panel.total).toBe(4);
    expect(panel.claimed).toBe(2);
    expect(panel.allocated).toBe(2);
    expect(panel.revoked).toBe(0);
    expect(panel.summaryLabel).toBe("2 of 4 passes claimed");
  });

  it("excludes REVOKED from total and claimed counts", () => {
    const panel = shapeCompPasses([
      ticket({ id: "1", status: "CLAIMED", claimedByEmail: "a@x.com" }),
      ticket({ id: "2", status: "ALLOCATED" }),
      ticket({ id: "3", status: "REVOKED", claimedByEmail: "old@x.com" }),
    ]);

    expect(panel.total).toBe(2);
    expect(panel.claimed).toBe(1);
    expect(panel.allocated).toBe(1);
    expect(panel.revoked).toBe(1);
    expect(panel.summaryLabel).toBe("1 of 2 passes claimed");
    expect(panel.rows).toHaveLength(3);
  });

  it("resolves attendee name and ticket type from lookup maps", () => {
    const panel = shapeCompPasses(
      [
        ticket({
          id: "1",
          status: "CLAIMED",
          claimedByEmail: "ada@example.com",
          claimedByRegistrationId: "reg-ada",
          ticketTypeId: "tt-vip",
        }),
        ticket({ id: "2", status: "ALLOCATED", ticketTypeId: "tt-ga" }),
      ],
      new Map([["reg-ada", "Ada Lovelace"]]),
      new Map([
        ["tt-vip", "VIP Comp"],
        ["tt-ga", "General Admission"],
      ])
    );

    expect(panel.rows[0].claimedAttendeeName).toBe("Ada Lovelace");
    expect(panel.rows[0].ticketTypeName).toBe("VIP Comp");
    expect(panel.rows[0].isClaimed).toBe(true);
    expect(panel.rows[1].claimedAttendeeName).toBeNull();
    expect(panel.rows[1].ticketTypeName).toBe("General Admission");
    expect(panel.rows[1].isClaimed).toBe(false);
  });

  it("uses singular 'pass' when total is 1", () => {
    const panel = shapeCompPasses([
      ticket({ id: "1", status: "CLAIMED", claimedByEmail: "a@x.com" }),
    ]);
    expect(panel.summaryLabel).toBe("1 of 1 pass claimed");
  });

  it("does not treat ALLOCATED rows as claimed even if email is set", () => {
    const panel = shapeCompPasses([
      ticket({
        id: "1",
        status: "ALLOCATED",
        claimedByEmail: "pending@example.com",
      }),
    ]);
    expect(panel.claimed).toBe(0);
    expect(panel.allocated).toBe(1);
    expect(panel.rows[0].isClaimed).toBe(false);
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
