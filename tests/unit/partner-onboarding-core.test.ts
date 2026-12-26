/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import { authorize } from "../../src/lib/authz";
import {
  isProtectedRouteFallback,
  isPublicRouteFallback,
} from "../../src/middleware";
import {
  PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H,
  PARTNER_ONBOARDING_MIN_INTERVAL_MS,
  PARTNER_ONBOARDING_TTL_MS,
  canSponsorRoleOpenOnboarding,
  canSponsorRoleOpenOrganizer,
  decideIssue,
  decideIssueThrottle,
  decideRedeem,
  emailIsOnSponsorRecord,
  expiresAtFrom,
  invitationPublicMetadata,
  onboardingRoleAfterRedeem,
  isExpiredAt,
  isPartnerOnboardingRedeemPath,
  isPartnerOnboardingWizardEnabled,
  isPartnerOnboardingWizardPath,
  postRedeemRedirectPath,
  redactOnboardingSecrets,
  stripClerkTicketFromUrl,
  urlContainsClerkTicket,
} from "../../src/lib/partner-onboarding-core";

const now = new Date("2026-08-15T12:00:00.000Z");

const pendingInvite = {
  status: "PENDING" as const,
  email: "ada@partner.test",
  sponsorId: "spn_1",
  expiresAt: expiresAtFrom(now),
};

describe("partner-onboarding-core (#1222)", () => {
  describe("M1 single-use / replay", () => {
    it("rejects a ticket presented after the invite was already redeemed", () => {
      const result = decideRedeem({
        invite: { ...pendingInvite, status: "REDEEMED" },
        sessionEmail: "ada@partner.test",
        sessionPresent: true,
        now,
        ticketPresented: true,
      });
      expect(result).toMatchObject({ ok: false, code: "invite_replayed" });
    });

    it("rejects a redeemed invite when no session is present (forwarded email)", () => {
      const result = decideRedeem({
        invite: { ...pendingInvite, status: "REDEEMED" },
        sessionEmail: null,
        sessionPresent: false,
        now,
        ticketPresented: false,
      });
      expect(result).toMatchObject({ ok: false, code: "invite_replayed" });
    });

    it("allows session resume after redemption without a ticket", () => {
      const result = decideRedeem({
        invite: { ...pendingInvite, status: "REDEEMED" },
        sessionEmail: "ada@partner.test",
        sessionPresent: true,
        now,
        ticketPresented: false,
      });
      expect(result).toEqual({ ok: true });
    });
  });

  describe("M2 expiry ≤ 24h", () => {
    it("issues a 24-hour expiry and never longer", () => {
      expect(PARTNER_ONBOARDING_TTL_MS).toBe(24 * 60 * 60 * 1000);
      expect(expiresAtFrom(now).getTime() - now.getTime()).toBe(
        PARTNER_ONBOARDING_TTL_MS
      );
      expect(PARTNER_ONBOARDING_TTL_MS).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    });

    it("rejects an expired PENDING invite", () => {
      const expiredAt = new Date(now.getTime() - 1);
      expect(isExpiredAt(expiredAt, now)).toBe(true);
      const result = decideRedeem({
        invite: { ...pendingInvite, expiresAt: expiredAt },
        sessionEmail: "ada@partner.test",
        sessionPresent: true,
        now,
        ticketPresented: false,
      });
      expect(result).toMatchObject({ ok: false, code: "invite_expired" });
    });
  });

  describe("M3 binding / no self-registration", () => {
    it("refuses issuance when the sponsor record does not exist", () => {
      const result = decideIssue({
        enabled: true,
        sponsorExists: false,
        eventSponsorBelongsToSponsor: true,
        email: "ada@partner.test",
        emailOnRecord: true,
        recentIssueCount24h: 0,
        lastIssuedAt: null,
        now,
      });
      expect(result).toMatchObject({ ok: false, code: "sponsor_not_found" });
    });

    it("refuses an email that is not already on the sponsor record", () => {
      expect(
        emailIsOnSponsorRecord("stranger@evil.test", { contactEmail: "ada@partner.test" }, [])
      ).toBe(false);
      const result = decideIssue({
        enabled: true,
        sponsorExists: true,
        eventSponsorBelongsToSponsor: true,
        email: "stranger@evil.test",
        emailOnRecord: false,
        recentIssueCount24h: 0,
        lastIssuedAt: null,
        now,
      });
      expect(result).toMatchObject({ ok: false, code: "email_not_on_record" });
    });

    it("accepts the embedded contact or a #1221 contact email", () => {
      expect(
        emailIsOnSponsorRecord("ada@partner.test", { contactEmail: "ada@partner.test" }, [])
      ).toBe(true);
      expect(
        emailIsOnSponsorRecord(
          "billing@partner.test",
          { contactEmail: "ada@partner.test" },
          [{ email: "billing@partner.test" }]
        )
      ).toBe(true);
    });

    it("rejects redeem when the session email is not the bound address", () => {
      const result = decideRedeem({
        invite: pendingInvite,
        sessionEmail: "mallory@other.test",
        sessionPresent: true,
        now,
        ticketPresented: false,
      });
      expect(result).toMatchObject({ ok: false, code: "email_mismatch" });
    });

    it("does not put a partner-creating role in invitation metadata", () => {
      const meta = invitationPublicMetadata({
        inviteId: "inv_1",
        sponsorId: "spn_1",
      });
      expect(meta.role).toBe("sponsor");
      expect(meta.partnerOnboardingSponsorId).toBe("spn_1");
    });
  });

  describe("M4 least privilege", () => {
    it("grants sponsor the onboarding portal and denies organizer/admin", () => {
      expect(canSponsorRoleOpenOnboarding("sponsor")).toBe(true);
      expect(canSponsorRoleOpenOrganizer("sponsor")).toBe(false);
      expect(authorize("sponsor", "organizer:view")).toBe(false);
      expect(authorize("sponsor", "organizer:admin")).toBe(false);
      expect(authorize("sponsor", "sponsor:portal")).toBe(true);
    });

    // #860: the former assertLeastPrivilegeForOnboarding refused every role except sponsor/admin.
    // The wizard grant is now the bound invite; redemption keeps responsibility roles and upgrades
    // only attendees/new accounts, so nobody is elevated to organizer or admin.
    it("keeps existing roles, upgrades attendees and never yields organizer access", () => {
      for (const role of ["speaker", "reviewer", "promoter", "checkin", "sponsor"]) {
        expect(canSponsorRoleOpenOnboarding(role)).toBe(true);
        expect(onboardingRoleAfterRedeem(role)).toBe(role);
        expect(authorize(onboardingRoleAfterRedeem(role) as never, "organizer:view")).toBe(false);
        expect(canSponsorRoleOpenOrganizer(onboardingRoleAfterRedeem(role))).toBe(false);
      }
      expect(onboardingRoleAfterRedeem("attendee")).toBe("sponsor");
      expect(onboardingRoleAfterRedeem(undefined)).toBe("sponsor");
      expect(onboardingRoleAfterRedeem("admin")).toBe("admin");
      expect(canSponsorRoleOpenOnboarding(null)).toBe(false);
    });

    it("protects the wizard and leaves the Clerk redeem page public", () => {
      expect(isPartnerOnboardingWizardPath("/sponsor/onboarding/inv_1")).toBe(true);
      expect(isPartnerOnboardingRedeemPath("/partner-onboarding/redeem")).toBe(true);
      expect(isProtectedRouteFallback("/sponsor/onboarding/inv_1")).toBe(true);
      expect(isProtectedRouteFallback("/organizer")).toBe(true);
      expect(isProtectedRouteFallback("/partner-onboarding/redeem")).toBe(false);
      expect(isPublicRouteFallback("/partner-onboarding/redeem")).toBe(true);
    });
  });

  describe("M5 no token leakage", () => {
    it("strips __clerk_ticket from the post-redeem URL", () => {
      const dirty =
        "https://app.example.invalid/partner-onboarding/redeem?invite=inv_1&__clerk_ticket=sekrit";
      expect(urlContainsClerkTicket(dirty)).toBe(true);
      expect(stripClerkTicketFromUrl(dirty)).toBe(
        "https://app.example.invalid/partner-onboarding/redeem?invite=inv_1"
      );
      expect(postRedeemRedirectPath("inv_1")).toBe("/sponsor/onboarding/inv_1");
      expect(urlContainsClerkTicket(postRedeemRedirectPath("inv_1"))).toBe(false);
    });

    it("redacts ticket/token/url fields before logging", () => {
      const redacted = redactOnboardingSecrets({
        inviteId: "inv_1",
        token: "sekrit-token",
        ticket: "sekrit-ticket",
        __clerk_ticket: "sekrit",
        url: "https://x.test/redeem?__clerk_ticket=sekrit",
        email: "ada@partner.test",
      });
      expect(redacted.token).toBe("[redacted]");
      expect(redacted.ticket).toBe("[redacted]");
      expect(redacted.__clerk_ticket).toBe("[redacted]");
      expect(String(redacted.url)).not.toContain("sekrit");
      expect(redacted.email).toBe("ada@partner.test");
    });
  });

  describe("M6 issuance throttle", () => {
    it("rejects a fourth issue in 24 hours", () => {
      const result = decideIssueThrottle({
        recentIssueCount24h: PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H,
        lastIssuedAt: null,
        now,
      });
      expect(result).toMatchObject({ ok: false, code: "throttled" });
    });

    it("rejects a re-issue inside the minimum interval", () => {
      const last = new Date(
        now.getTime() - PARTNER_ONBOARDING_MIN_INTERVAL_MS + 1_000
      );
      const result = decideIssueThrottle({
        recentIssueCount24h: 1,
        lastIssuedAt: last,
        now,
      });
      expect(result).toMatchObject({ ok: false, code: "throttled" });
    });

    it("allows a later re-issue after the interval when under the 24h cap", () => {
      const last = new Date(
        now.getTime() - PARTNER_ONBOARDING_MIN_INTERVAL_MS - 1_000
      );
      const result = decideIssueThrottle({
        recentIssueCount24h: 1,
        lastIssuedAt: last,
        now,
      });
      expect(result).toEqual({ ok: true });
    });
  });

  describe("feature flag", () => {
    it("defaults on and can be killed via env", () => {
      expect(isPartnerOnboardingWizardEnabled({})).toBe(true);
      expect(
        isPartnerOnboardingWizardEnabled({
          PARTNER_ONBOARDING_WIZARD_ENABLED: "0",
        })
      ).toBe(false);
    });
  });
});
