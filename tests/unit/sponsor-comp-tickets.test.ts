/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  buildCompClaimPath,
  buildCompClaimUrl,
  COMP_ALLOTMENT_OVERRIDE_KEY,
  compClaimUnavailableReason,
  computeCompAllotmentUsage,
  hashCompClaimToken,
  isCompClaimTokenShape,
  issueCompClaimToken,
  mergeCompAllotmentOverride,
  readCompAllotmentOverride,
  resolveCompAllotment,
} from "@/lib/sponsor-comp-tickets";

describe("resolveCompAllotment", () => {
  it("uses tier.ticketsIncluded when no override", () => {
    expect(
      resolveCompAllotment({ tierTicketsIncluded: 6, customBenefits: null })
    ).toBe(6);
  });

  it("uses customBenefits override when set", () => {
    expect(
      resolveCompAllotment({
        tierTicketsIncluded: 6,
        customBenefits: { [COMP_ALLOTMENT_OVERRIDE_KEY]: 10 },
      })
    ).toBe(10);
  });

  it("allows override of zero", () => {
    expect(
      resolveCompAllotment({
        tierTicketsIncluded: 6,
        customBenefits: { [COMP_ALLOTMENT_OVERRIDE_KEY]: 0 },
      })
    ).toBe(0);
  });

  it("floors and clamps negative values", () => {
    expect(
      resolveCompAllotment({
        tierTicketsIncluded: -3,
        customBenefits: null,
      })
    ).toBe(0);
    expect(
      resolveCompAllotment({
        tierTicketsIncluded: 4,
        customBenefits: { [COMP_ALLOTMENT_OVERRIDE_KEY]: 2.9 },
      })
    ).toBe(2);
  });
});

describe("mergeCompAllotmentOverride / readCompAllotmentOverride", () => {
  it("writes and clears override without dropping other keys", () => {
    const withOther = mergeCompAllotmentOverride({ logoNote: "big" }, 4);
    expect(withOther).toEqual({
      logoNote: "big",
      [COMP_ALLOTMENT_OVERRIDE_KEY]: 4,
    });
    expect(readCompAllotmentOverride(withOther)).toBe(4);

    const cleared = mergeCompAllotmentOverride(withOther, null);
    expect(cleared).toEqual({ logoNote: "big" });
    expect(readCompAllotmentOverride(cleared)).toBeNull();
  });

  it("returns null customBenefits when empty after clear", () => {
    const only = mergeCompAllotmentOverride(null, 2);
    expect(only).toEqual({ [COMP_ALLOTMENT_OVERRIDE_KEY]: 2 });
    expect(mergeCompAllotmentOverride(only, null)).toBeNull();
  });
});

describe("computeCompAllotmentUsage — allotment enforcement + claimed/remaining", () => {
  it("computes claimed, open, remaining from seat statuses", () => {
    const usage = computeCompAllotmentUsage(5, [
      { status: "ALLOCATED" },
      { status: "SENT" },
      { status: "CLAIMED" },
      { status: "REVOKED" },
      { status: "CLAIMED" },
    ]);
    expect(usage.allotment).toBe(5);
    expect(usage.claimed).toBe(2);
    expect(usage.open).toBe(2);
    expect(usage.used).toBe(4);
    expect(usage.revoked).toBe(1);
    expect(usage.remaining).toBe(1);
    expect(usage.summaryLabel).toBe("2 claimed · 1 of 5 remaining");
  });

  it("cannot allocate more than remaining (allotment enforcement)", () => {
    const usage = computeCompAllotmentUsage(3, [
      { status: "ALLOCATED" },
      { status: "CLAIMED" },
    ]);
    expect(usage.remaining).toBe(1);
    expect(usage.canAllocate(1)).toBe(true);
    expect(usage.canAllocate(2)).toBe(false);
    expect(usage.canAllocate(0)).toBe(false);
    expect(usage.canAllocate(-1)).toBe(false);
  });

  it("treats revoked seats as freeing capacity", () => {
    const usage = computeCompAllotmentUsage(2, [
      { status: "REVOKED" },
      { status: "REVOKED" },
    ]);
    expect(usage.used).toBe(0);
    expect(usage.remaining).toBe(2);
    expect(usage.canAllocate(2)).toBe(true);
  });

  it("blocks all allocate when allotment is zero", () => {
    const usage = computeCompAllotmentUsage(0, []);
    expect(usage.canAllocate(1)).toBe(false);
    expect(usage.summaryLabel).toBe("No comp allotment");
  });

  it("never reports negative remaining when over-issued", () => {
    // Defensive: if data drifts past allotment, remaining floors at 0.
    const usage = computeCompAllotmentUsage(1, [
      { status: "CLAIMED" },
      { status: "ALLOCATED" },
    ]);
    expect(usage.remaining).toBe(0);
    expect(usage.canAllocate(1)).toBe(false);
  });
});

describe("claim token issue + hash", () => {
  it("issues base64url token, stores only hash, and verifies shape", () => {
    const { token, tokenHash, expiresAt } = issueCompClaimToken();
    expect(isCompClaimTokenShape(token)).toBe(true);
    expect(tokenHash).toBe(hashCompClaimToken(token));
    expect(tokenHash).not.toBe(token);
    expect(expiresAt).toBeNull();
  });

  it("rejects reused-token pattern via status CLAIMED", () => {
    const reason = compClaimUnavailableReason({
      status: "CLAIMED",
      claimTokenExpiresAt: null,
      eventSlug: "example-conf-2026",
      expectedEventSlug: "example-conf-2026",
    });
    expect(reason).toMatch(/already been claimed/i);
  });

  it("rejects expired tokens", () => {
    const reason = compClaimUnavailableReason({
      status: "ALLOCATED",
      claimTokenExpiresAt: new Date("2020-01-01T00:00:00Z"),
      eventSlug: "example-conf-2026",
      expectedEventSlug: "example-conf-2026",
      now: new Date("2026-07-22T00:00:00Z"),
    });
    expect(reason).toMatch(/expired/i);
  });

  it("rejects revoked tokens", () => {
    const reason = compClaimUnavailableReason({
      status: "REVOKED",
      claimTokenExpiresAt: null,
      eventSlug: "example-conf-2026",
      expectedEventSlug: "example-conf-2026",
    });
    expect(reason).toMatch(/revoked/i);
  });

  it("rejects event slug mismatch", () => {
    const reason = compClaimUnavailableReason({
      status: "SENT",
      claimTokenExpiresAt: null,
      eventSlug: "other",
      expectedEventSlug: "example-conf-2026",
    });
    expect(reason).toMatch(/not valid for this event/i);
  });

  it("allows open unexpired seats", () => {
    expect(
      compClaimUnavailableReason({
        status: "ALLOCATED",
        claimTokenExpiresAt: new Date("2099-01-01T00:00:00Z"),
        eventSlug: "example-conf-2026",
        expectedEventSlug: "example-conf-2026",
        now: new Date("2026-07-22T00:00:00Z"),
      })
    ).toBeNull();
    expect(
      compClaimUnavailableReason({
        status: "SENT",
        claimTokenExpiresAt: null,
        eventSlug: "example-conf-2026",
        expectedEventSlug: "example-conf-2026",
      })
    ).toBeNull();
  });
});

describe("claim URL helpers", () => {
  it("builds public claim path and absolute URL", () => {
    const path = buildCompClaimPath("example-conf-2026", "abc");
    expect(path).toBe("/events/example-conf-2026/sponsor-claim/abc");
    expect(buildCompClaimUrl("example-conf-2026", "tok123", "https://app.example")).toBe(
      "https://app.example/events/example-conf-2026/sponsor-claim/tok123"
    );
  });
});

/**
 * Pure model of the claim redemption transition used by claimCompTicket.
 * Mirrors service invariants without a database.
 */
function simulateClaim(
  seat: {
    status: string;
    claimTokenExpiresAt: Date | null;
    claimTokenHash: string;
  },
  input: {
    rawToken: string;
    eventSlug: string;
    expectedEventSlug: string;
    now?: Date;
  }
):
  | { ok: true; nextStatus: "CLAIMED"; registration: { paidAmountCents: 0; status: "CONFIRMED" } }
  | { ok: false; error: string } {
  if (hashCompClaimToken(input.rawToken) !== seat.claimTokenHash) {
    return { ok: false, error: "This claim link is invalid." };
  }
  const unavailable = compClaimUnavailableReason({
    status: seat.status,
    claimTokenExpiresAt: seat.claimTokenExpiresAt,
    eventSlug: input.eventSlug,
    expectedEventSlug: input.expectedEventSlug,
    now: input.now,
  });
  if (unavailable) return { ok: false, error: unavailable };
  return {
    ok: true,
    nextStatus: "CLAIMED",
    registration: { paidAmountCents: 0, status: "CONFIRMED" },
  };
}

describe("claim redemption (token → Registration, reuse rejected)", () => {
  it("creates a comp Registration shape and flips status to CLAIMED", () => {
    const { token, tokenHash } = issueCompClaimToken();
    const seat = {
      status: "ALLOCATED",
      claimTokenExpiresAt: null as Date | null,
      claimTokenHash: tokenHash,
    };
    const first = simulateClaim(seat, {
      rawToken: token,
      eventSlug: "example-conf-2026",
      expectedEventSlug: "example-conf-2026",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.nextStatus).toBe("CLAIMED");
    expect(first.registration.status).toBe("CONFIRMED");
    expect(first.registration.paidAmountCents).toBe(0);

    // Reuse after claim
    const second = simulateClaim(
      { ...seat, status: "CLAIMED" },
      {
        rawToken: token,
        eventSlug: "example-conf-2026",
        expectedEventSlug: "example-conf-2026",
      }
    );
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error).toMatch(/already been claimed/i);
  });

  it("rejects expired token on claim", () => {
    const { token, tokenHash } = issueCompClaimToken({
      expiresAt: new Date("2020-06-01T00:00:00Z"),
    });
    const result = simulateClaim(
      {
        status: "SENT",
        claimTokenExpiresAt: new Date("2020-06-01T00:00:00Z"),
        claimTokenHash: tokenHash,
      },
      {
        rawToken: token,
        eventSlug: "example-conf-2026",
        expectedEventSlug: "example-conf-2026",
        now: new Date("2026-07-22T00:00:00Z"),
      }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/expired/i);
  });

  it("rejects wrong raw token even if seat is open", () => {
    const { tokenHash } = issueCompClaimToken();
    const result = simulateClaim(
      {
        status: "ALLOCATED",
        claimTokenExpiresAt: null,
        claimTokenHash: tokenHash,
      },
      {
        rawToken: issueCompClaimToken().token,
        eventSlug: "example-conf-2026",
        expectedEventSlug: "example-conf-2026",
      }
    );
    expect(result.ok).toBe(false);
  });
});
