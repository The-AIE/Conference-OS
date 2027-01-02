/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { planApprovalSponsorContacts } from "@/lib/community-partner-approval-contact-plan";
import { emailIsOnSponsorRecord } from "@/lib/partner-onboarding-core";

const now = new Date("2026-12-27T12:00:00Z");
const old = { name: "Original", email: "old@example.test" };
const next = { name: "New organizer", email: "new@example.test" };
const sponsor = { clerkUserId: null as string | null, contactName: old.name, contactEmail: old.email,
  contacts: [] as { email: string; isPrimary: boolean }[] };
const pending = { email: next.email, status: "PENDING", expiresAt: new Date(now.getTime() + 1),
  revokedAt: null as Date | null };

describe("approval contact preflight (#888 / #926)", () => {
  it("does not make a newly verified mailbox eligible for a bound legacy account", () => {
    const bound = { ...sponsor, clerkUserId: "existing-account" };
    expect(emailIsOnSponsorRecord(next.email, bound, bound.contacts)).toBe(false);
    // Naive addition changes legacy eligibility, including at sibling events.
    expect(emailIsOnSponsorRecord(next.email, bound, [
      { email: old.email }, { email: next.email },
    ])).toBe(true);
    expect(planApprovalSponsorContacts(bound, [old, next], [], now))
      .toEqual({ ok: false, reason: "implicit_grant" });
  });
  it("allows a repeat of the already eligible embedded contact without writes", () => {
    expect(planApprovalSponsorContacts({ ...sponsor, clerkUserId: "existing-account" },
      [{ ...old, email: " OLD@EXAMPLE.TEST " }, old], [], now))
      .toEqual({ ok: true, preserveEmbedded: false, additions: [] });
  });
  it("preserves an embedded primary and de-duplicates proposed additions", () => {
    expect(planApprovalSponsorContacts(sponsor, [old, next, { ...next, email: "NEW@EXAMPLE.TEST" }], [], now))
      .toEqual({ ok: true, preserveEmbedded: true, additions: [next] });
  });
  it("never treats a displaced embedded address as eligible when structured rows exist", () => {
    const structured = { ...sponsor, clerkUserId: "existing-account",
      contacts: [{ email: next.email, isPrimary: true }] };
    expect(planApprovalSponsorContacts(structured, [old], [], now))
      .toEqual({ ok: false, reason: "implicit_grant" });
  });
  it("does not newly activate a live prior invite, even if assigned to a sibling event", () => {
    expect(planApprovalSponsorContacts(sponsor, [next], [pending], now))
      .toEqual({ ok: false, reason: "implicit_grant" });
    expect(planApprovalSponsorContacts(sponsor, [next], [
      { ...pending, status: "REDEEMED", expiresAt: now },
    ], now)).toEqual({ ok: false, reason: "implicit_grant" });
  });
  it("does not treat expired or revoked invites as new grants", () => {
    for (const invite of [{ ...pending, expiresAt: now }, { ...pending, revokedAt: now },
      { ...pending, status: "EXPIRED" }, { ...pending, status: "REVOKED" }]) {
      expect(planApprovalSponsorContacts(sponsor, [next], [invite], now))
        .toEqual({ ok: true, preserveEmbedded: true, additions: [next] });
    }
  });
  it("refuses replacing an unusable embedded primary or ambiguous structured primary", () => {
    expect(planApprovalSponsorContacts({ ...sponsor, contactName: "" }, [next], [], now))
      .toEqual({ ok: false, reason: "ambiguous_primary" });
    expect(planApprovalSponsorContacts({ ...sponsor, contacts: [{ email: old.email, isPrimary: false }] },
      [next], [], now)).toEqual({ ok: false, reason: "ambiguous_primary" });
  });
  it("rejects empty and invalid proposed contact input without partial results", () => {
    expect(planApprovalSponsorContacts(sponsor, [], [], now)).toEqual({ ok: false, reason: "invalid" });
    expect(planApprovalSponsorContacts(sponsor, [next, { name: "", email: "invalid" }], [], now))
      .toEqual({ ok: false, reason: "invalid" });
  });
});
