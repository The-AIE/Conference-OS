/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";
import {
  countActivePartnerGrants,
  resolveCommunityPartnerLink,
  resolvePartnerPassAllowance,
  scholarshipGrantOccupiesSlot,
} from "@/lib/partner-pass-budget";

const reciprocalNotes = encodeCommunityPartnerNotes({
  affiliateOrgId: "org-1",
  eventSponsorId: "es-1",
});

describe("resolvePartnerPassAllowance", () => {
  it("uses the partner quota when no override is set", () => {
    expect(resolvePartnerPassAllowance({ orgQuota: 5, customBenefits: null })).toBe(5);
  });

  it("honors a restrictive override below the partner quota", () => {
    expect(
      resolvePartnerPassAllowance({
        orgQuota: 5,
        customBenefits: { compTicketAllotment: 2 },
      }),
    ).toBe(2);
  });

  it("keeps the partner quota when an override would raise it", () => {
    expect(
      resolvePartnerPassAllowance({
        orgQuota: 3,
        customBenefits: { compTicketAllotment: 9 },
      }),
    ).toBe(3);
  });

  it("ignores overrides when the published default is requested", () => {
    expect(
      resolvePartnerPassAllowance({
        orgQuota: 4,
        customBenefits: { compTicketAllotment: 1 },
        honorOverride: false,
      }),
    ).toBe(4);
  });
});

describe("countActivePartnerGrants", () => {
  it("counts scholarships and open comps, and drops revoked seats", () => {
    expect(
      countActivePartnerGrants({
        scholarships: [{ id: "sch-1", registrationId: "reg-sch" }],
        seats: [
          { id: "seat-open", status: "SENT" },
          { id: "seat-revoked", status: "REVOKED" },
        ],
      }),
    ).toBe(2);
  });

  it("counts a claimed seat and scholarship once when they share a registration", () => {
    expect(
      countActivePartnerGrants({
        scholarships: [{ id: "sch-1", registrationId: "reg-shared" }],
        seats: [
          {
            id: "seat-claimed",
            status: "CLAIMED",
            claimedByRegistrationId: "reg-shared",
          },
        ],
      }),
    ).toBe(1);
  });

  it("releases capacity after the last active seat is revoked", () => {
    expect(
      countActivePartnerGrants({
        scholarships: [],
        seats: [{ id: "seat-1", status: "REVOKED" }],
      }),
    ).toBe(0);
  });
});

describe("scholarshipGrantOccupiesSlot", () => {
  it("keeps a live registration counted after the application leaves APPROVED", () => {
    expect(
      scholarshipGrantOccupiesSlot({
        status: "DENIED",
        registrationId: "reg-1",
        registrationStatus: "CONFIRMED",
      }),
    ).toBe(true);
  });

  it("releases a cancelled scholarship registration", () => {
    expect(
      scholarshipGrantOccupiesSlot({
        status: "APPROVED",
        registrationId: "reg-1",
        registrationStatus: "CANCELLED",
      }),
    ).toBe(false);
  });
});

describe("resolveCommunityPartnerLink", () => {
  const sponsor = { id: "es-1", eventId: "event-1", notes: reciprocalNotes };
  const org = { id: "org-1", eventId: "event-1", notes: reciprocalNotes };

  it("accepts a reciprocal same-event link", () => {
    expect(
      resolveCommunityPartnerLink({
        eventId: "event-1",
        eventSponsor: sponsor,
        affiliateOrg: org,
      }),
    ).toBe("linked");
  });

  it("rejects a one-way organization link", () => {
    expect(
      resolveCommunityPartnerLink({
        eventId: "event-1",
        eventSponsor: { ...sponsor, notes: encodeCommunityPartnerNotes({}) },
        affiliateOrg: org,
      }),
    ).toBe("invalid");
  });

  it("rejects a mismatched organization link", () => {
    expect(
      resolveCommunityPartnerLink({
        eventId: "event-1",
        eventSponsor: {
          ...sponsor,
          notes: encodeCommunityPartnerNotes({
            affiliateOrgId: "org-other",
            eventSponsorId: "es-1",
          }),
        },
        affiliateOrg: org,
      }),
    ).toBe("invalid");
  });

  it("treats an ordinary sponsor with no partner markers as unlinked", () => {
    expect(
      resolveCommunityPartnerLink({
        eventId: "event-1",
        eventSponsor: { id: "es-gold", eventId: "event-1", notes: "Gold sponsor" },
        affiliateOrg: null,
      }),
    ).toBe("unlinked");
  });
});
