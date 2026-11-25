/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/sponsor-consent-server", () => ({
  BADGE_SCAN_OPT_OUT_RETRY_EVENT: "consent/badge-scan-opt-out.retry",
  recordLostBadgeScanOptOut: vi.fn(),
}));

import { lostOptOutFromUnknown } from "../../src/inngest/badge-scan-opt-out-retry";
import { functions } from "../../src/inngest/functions";

describe("badge-scan opt-out retry job (#329 r4683800289)", () => {
  it("keeps the reference stamp when the event carries one, and drops one it can't read (r4689992633)", () => {
    const base = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    expect(lostOptOutFromUnknown({ ...base, choicesBefore: "2026-11-24T18:05:00.000Z" })).toEqual({
      ...base,
      choicesBefore: "2026-11-24T18:05:00.000Z",
    });
    expect(lostOptOutFromUnknown({ ...base, choicesBefore: null })).toEqual({ ...base, choicesBefore: null });
    expect(lostOptOutFromUnknown({ ...base, choicesBefore: "not a date" })).toEqual(base);
    expect(lostOptOutFromUnknown(base)).toEqual(base);
  });

  it("keeps a valid holder digest and grant, and drops malformed ones (r4691120633, r4691119680)", () => {
    const base = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    const digest = "a".repeat(64);
    expect(
      lostOptOutFromUnknown({ ...base, holderDigest: digest, grantSponsorSharing: { sponsorTierIds: ["tier_1"] } })
    ).toEqual({ ...base, holderDigest: digest, grantSponsorSharing: { sponsorTierIds: ["tier_1"] } });
    expect(lostOptOutFromUnknown({ ...base, grantSponsorSharing: { sponsorTierIds: "all" } })).toEqual({
      ...base,
      grantSponsorSharing: { sponsorTierIds: "all" },
    });
    expect(lostOptOutFromUnknown({ ...base, holderDigest: "not-hex", grantSponsorSharing: { sponsorTierIds: [7] } })).toEqual(base);
  });

  it("accepts only a payload with a registration, an event and a valid request time", () => {
    const job = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    expect(lostOptOutFromUnknown(job)).toEqual(job);
    for (const bad of [
      null,
      "reg_1",
      { ...job, registrationId: "" },
      { ...job, eventId: 7 },
      { ...job, requestedAt: "yesterday" },
      { registrationId: "reg_1", eventId: "evt_1" },
    ]) {
      expect(lostOptOutFromUnknown(bad)).toBeNull();
    }
  });

  it("is registered with the app's Inngest functions", async () => {
    const { badgeScanOptOutRetry } = await import("../../src/inngest/badge-scan-opt-out-retry");
    expect(functions).toContain(badgeScanOptOutRetry);
  });
});
