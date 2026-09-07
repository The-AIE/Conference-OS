/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  SCARCITY_REMAINING_CAP,
  SCARCITY_REMAINING_FRACTION,
  formatEventCardStatsLine,
  formatPublicRegisteredCount,
  formatTicketRemainingLabel,
  formatPublishedTicketRemainingLabel,
  getCapacityAvailabilityMessage,
  isMeaningfullyLimited,
} from "../../src/lib/public-availability-messaging";

describe("isMeaningfullyLimited (#269)", () => {
  it("treats remaining ≤ absolute cap as limited once some inventory is gone", () => {
    expect(isMeaningfullyLimited(SCARCITY_REMAINING_CAP, 3000)).toBe(true);
    // Above absolute cap AND above 10% of 3000 (300) → plentiful.
    expect(isMeaningfullyLimited(400, 3000)).toBe(false);
  });

  it("treats remaining ≤ 10% of capacity as limited even above the cap", () => {
    expect(isMeaningfullyLimited(10, 100)).toBe(true);
    // 1000 capacity → 10% = 100; 80 is limited by fraction.
    expect(isMeaningfullyLimited(80, 1000)).toBe(
      80 <= 1000 * SCARCITY_REMAINING_FRACTION
    );
    expect(isMeaningfullyLimited(80, 1000)).toBe(true);
    // 200 remaining of 1000 is 20% — not limited.
    expect(isMeaningfullyLimited(200, 1000)).toBe(false);
  });

  it("does not cry scarcity for an empty mid-size pool still fully available", () => {
    // 40 of 40: hits absolute cap but nothing sold — not public scarcity.
    expect(isMeaningfullyLimited(40, 40)).toBe(false);
    expect(isMeaningfullyLimited(3000, 3000)).toBe(false);
  });

  it("allows scarcity copy for tiny unsold pools (capacity ≤ 10)", () => {
    expect(isMeaningfullyLimited(8, 8)).toBe(true);
  });

  it("treats zero remaining as limited (sold-out territory)", () => {
    expect(isMeaningfullyLimited(0, 3000)).toBe(true);
  });
});

describe("getCapacityAvailabilityMessage (#269)", () => {
  it("returns Registration open when capacity is null/uncapped", () => {
    expect(
      getCapacityAvailabilityMessage({ capacity: null, occupied: 0 })
    ).toMatchObject({
      state: "uncapped",
      remaining: null,
      message: "Registration open",
      showScarcity: false,
    });
  });

  it("does not advertise full capacity as N of N remaining", () => {
    const msg = getCapacityAvailabilityMessage({
      capacity: 3000,
      occupied: 0,
    });
    expect(msg.state).toBe("open");
    expect(msg.message).toBe("Registration open");
    expect(msg.showScarcity).toBe(false);
    expect(msg.message).not.toMatch(/3000/);
    expect(msg.message).not.toMatch(/remaining/i);
  });

  it("surfaces scarcity only when supply is meaningfully limited", () => {
    expect(
      getCapacityAvailabilityMessage({ capacity: 3000, occupied: 2950 })
    ).toMatchObject({
      state: "limited",
      remaining: 50,
      message: "Only 50 spots left",
      showScarcity: true,
    });

    expect(
      getCapacityAvailabilityMessage({ capacity: 3000, occupied: 2999 })
    ).toMatchObject({
      state: "limited",
      remaining: 1,
      message: "Only 1 spot left",
      showScarcity: true,
    });
  });

  it("reports sold out when occupied meets or exceeds capacity", () => {
    expect(
      getCapacityAvailabilityMessage({ capacity: 100, occupied: 100 })
    ).toMatchObject({
      state: "sold-out",
      remaining: 0,
      message: "Sold out",
      showScarcity: false,
    });
    expect(
      getCapacityAvailabilityMessage({ capacity: 100, occupied: 120 })
    ).toMatchObject({
      state: "sold-out",
      remaining: 0,
      message: "Sold out",
    });
  });

  it("treats non-positive capacity as uncapped", () => {
    expect(
      getCapacityAvailabilityMessage({ capacity: 0, occupied: 0 }).state
    ).toBe("uncapped");
  });
});

describe("getCapacityAvailabilityMessage closed/past event (#745)", () => {
  it("never shows Registration open when registrationClosed (uncapped)", () => {
    expect(
      getCapacityAvailabilityMessage({
        capacity: null,
        occupied: 0,
        registrationClosed: true,
      })
    ).toMatchObject({
      state: "closed",
      remaining: null,
      capacity: null,
      message: "Registration closed",
      showScarcity: false,
    });
    expect(
      getCapacityAvailabilityMessage({
        capacity: null,
        occupied: 12,
        registrationClosed: true,
      }).message
    ).not.toMatch(/open/i);
  });

  it("never shows Registration open when registrationClosed (capped, remaining)", () => {
    expect(
      getCapacityAvailabilityMessage({
        capacity: 3000,
        occupied: 100,
        registrationClosed: true,
      })
    ).toMatchObject({
      state: "closed",
      remaining: 2900,
      capacity: 3000,
      message: "Registration closed",
      showScarcity: false,
    });
  });

  it("prefers closed over sold-out and scarcity copy", () => {
    expect(
      getCapacityAvailabilityMessage({
        capacity: 100,
        occupied: 100,
        registrationClosed: true,
      })
    ).toMatchObject({
      state: "closed",
      message: "Registration closed",
      showScarcity: false,
    });
    expect(
      getCapacityAvailabilityMessage({
        capacity: 3000,
        occupied: 2990,
        registrationClosed: true,
      }).message
    ).toBe("Registration closed");
  });

  it("leaves live events unchanged when registrationClosed is false/omitted", () => {
    expect(
      getCapacityAvailabilityMessage({
        capacity: null,
        occupied: 0,
        registrationClosed: false,
      })
    ).toMatchObject({
      state: "uncapped",
      message: "Registration open",
    });
    expect(
      getCapacityAvailabilityMessage({ capacity: 3000, occupied: 0 })
    ).toMatchObject({
      state: "open",
      message: "Registration open",
    });
    expect(
      getCapacityAvailabilityMessage({
        capacity: 3000,
        occupied: 2950,
        registrationClosed: false,
      })
    ).toMatchObject({
      state: "limited",
      message: "Only 50 spots left",
      showScarcity: true,
    });
  });
});

describe("formatPublicRegisteredCount (#269)", () => {
  it("hides zero registered (no empty social proof)", () => {
    expect(formatPublicRegisteredCount(0)).toBeNull();
    expect(formatPublicRegisteredCount(-3)).toBeNull();
    expect(formatPublicRegisteredCount(Number.NaN)).toBeNull();
  });

  it("shows positive counts", () => {
    expect(formatPublicRegisteredCount(1)).toBe("1 registered");
    expect(formatPublicRegisteredCount(42)).toBe("42 registered");
  });
});

describe("formatEventCardStatsLine (#269)", () => {
  it("omits registered when count is zero", () => {
    expect(
      formatEventCardStatsLine({ registered: 0, sessions: 12, tracks: 3 })
    ).toBe("12 sessions · 3 tracks");
  });

  it("includes registered when there is traction", () => {
    expect(
      formatEventCardStatsLine({ registered: 7, sessions: 12, tracks: 3 })
    ).toBe("7 registered · 12 sessions · 3 tracks");
  });
});

describe("formatTicketRemainingLabel (#269)", () => {
  it("hides plentiful ticket inventory", () => {
    expect(
      formatTicketRemainingLabel({ remaining: 3000, quantity: 3000 })
    ).toBeNull();
    expect(
      formatTicketRemainingLabel({ remaining: 500, quantity: 1000 })
    ).toBeNull();
  });

  it("shows scarcity when remaining is low", () => {
    expect(
      formatTicketRemainingLabel({ remaining: 5, quantity: 100 })
    ).toBe("Only 5 left");
    expect(
      formatTicketRemainingLabel({ remaining: 1, quantity: 100 })
    ).toBe("Only 1 left");
  });

  it("reports sold out at zero remaining", () => {
    expect(
      formatTicketRemainingLabel({ remaining: 0, quantity: 100 })
    ).toBe("Sold out");
  });
});

describe('formatPublishedTicketRemainingLabel (#1832)', () => {
  it('suppresses every remaining-count phrase unless publication is explicitly enabled', () => {
    expect(
      formatPublishedTicketRemainingLabel({
        publishRemainingCount: false,
        remaining: 1,
        quantity: 100,
      }),
    ).toBeNull();
    expect(
      formatPublishedTicketRemainingLabel({
        publishRemainingCount: true,
        remaining: 1,
        quantity: 100,
      }),
    ).toBe('Only 1 left');
  });
});
