/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it } from "vitest";
import { deliveryFence, deliveryPlan } from "@/lib/community-partner-invites/plan";

const now = new Date("2026-12-26T12:00:00Z");
const old = new Date("2026-12-26T10:00:00Z");
const cutoff = new Date("2026-12-26T11:00:00Z");
const scope = { eventId: "A", applicationId: "app", organizerId: "org" };
const email = "organizer@example.invalid";

function recipient(): Parameters<typeof deliveryPlan>[0] {
  return {
    id: "org", applicationId: "app", email, updatedAt: old,
    deliveryState: "FAILED", deliveryClaimedAt: null, inviteId: "invite",
    invite: {
      id: "invite", sponsorId: "company", eventSponsorId: "link", email,
      status: "PENDING", redeemedAt: null, revokedAt: null, completedAt: null,
      clerkUserId: null, wizardStep: "profile", expiresAt: new Date(now.getTime() + 1),
      clerkInvitationId: null, clerkSignInTokenId: null,
    },
    application: {
      id: "app", status: "APPROVED", eventId: "A", eventSponsorId: "link",
      event: { demoMode: false },
      eventSponsor: {
        id: "link", eventId: "A", sponsorId: "company",
        tier: { eventId: "A", kind: "LEVEL", name: "Community Partner", price: 0 },
        sponsor: { contactEmail: email, contacts: [{ email }] },
      },
    },
  };
}

function plan(row: ReturnType<typeof recipient>) {
  return deliveryPlan(row, scope, now, cutoff);
}

it("resumes only a committed queue and never infers a failed send from a deleted link", () => {
  const row = recipient();
  row.invite = null;
  row.inviteId = null;
  expect(plan(row)).toBe("reconcile");
  row.deliveryState = "SENT";
  expect(plan(row)).toBe("reconcile");
  row.deliveryState = "QUEUED";
  expect(plan(row)).toBe("resume");
  row.deliveryState = "SENDING";
  row.deliveryClaimedAt = now;
  expect(plan(row)).toBe("busy");
  row.deliveryClaimedAt = old;
  expect(plan(row)).toBe("reconcile");
  row.deliveryState = null;
  row.deliveryClaimedAt = null;
  expect(plan(row)).toBe("blocked");
});

it("separates failed, uncertain, delivered and expired invitations", () => {
  const row = recipient();
  if (!row.invite) throw new Error("fixture");
  expect(plan(row)).toBe("retry");
  row.invite.clerkInvitationId = "provider";
  expect(plan(row)).toBe("reconcile");
  row.deliveryState = "SENT";
  expect(plan(row)).toBe("sent");
  row.invite.expiresAt = now;
  expect(plan(row)).toBe("retry");
  row.deliveryState = "SENDING";
  row.deliveryClaimedAt = old;
  expect(plan(row)).toBe("reconcile");
});

it("never retries a redeemed, completed, bound or revoked link even after expiry", () => {
  const row = recipient();
  if (!row.invite) throw new Error("fixture");
  row.invite.expiresAt = old;
  row.invite.redeemedAt = old;
  expect(plan(row)).toBe("redeemed");
  row.invite.redeemedAt = null;
  row.invite.status = "REDEEMED";
  expect(plan(row)).toBe("redeemed");
  row.invite.status = "EXPIRED";
  row.invite.completedAt = old;
  expect(plan(row)).toBe("redeemed");
  row.invite.completedAt = null;
  row.invite.clerkUserId = "existing";
  expect(plan(row)).toBe("redeemed");
  row.invite.clerkUserId = null;
  row.invite.revokedAt = old;
  expect(plan(row)).toBe("revoked");
  row.invite.revokedAt = null;
  row.invite.status = "REVOKED";
  expect(plan(row)).toBe("revoked");
});

it("rejects a sibling sponsorship even for the same company and mailbox", () => {
  const row = recipient();
  if (!row.invite) throw new Error("fixture");
  expect(deliveryPlan(row, { ...scope, eventId: "B" }, now, cutoff)).toBe("blocked");
  expect(deliveryPlan(row, { ...scope, organizerId: "other" }, now, cutoff)).toBe("blocked");
  expect(deliveryPlan(row, { ...scope, applicationId: "other" }, now, cutoff)).toBe("blocked");
  row.invite.eventSponsorId = "sibling";
  expect(plan(row)).toBe("blocked");
  row.invite.eventSponsorId = "link";
  row.invite.sponsorId = "other";
  expect(plan(row)).toBe("blocked");
  row.invite.sponsorId = "company";
  row.invite.email = "other@example.invalid";
  expect(plan(row)).toBe("blocked");
});

it("rechecks approval, demo, contact eligibility and tier", () => {
  const row = recipient();
  const link = row.application.eventSponsor;
  if (!link) throw new Error("fixture");
  row.application.status = "DECLINED";
  expect(plan(row)).toBe("blocked");
  row.application.status = "PENDING";
  expect(plan(row)).toBe("blocked");
  row.application.status = "APPROVED";
  row.application.event.demoMode = true;
  expect(plan(row)).toBe("blocked");
  row.application.event.demoMode = false;
  link.sponsor.contacts = [{ email: "other@example.invalid" }];
  expect(plan(row)).toBe("blocked");
  link.sponsor.contacts = [];
  expect(plan(row)).toBe("retry");
  link.tier.price = 1;
  expect(plan(row)).toBe("blocked");
  link.tier.price = 0;
  link.tier.eventId = "B";
  expect(plan(row)).toBe("blocked");
  row.application.eventSponsor = null;
  expect(plan(row)).toBe("blocked");
});

it("does not call a fresh claim busy when its invitation was revoked, accepted or is out of scope", () => {
  const row = recipient();
  row.deliveryState = "SENDING";
  row.deliveryClaimedAt = now;
  expect(plan(row)).toBe("busy");
  row.invite!.revokedAt = now;
  expect(plan(row)).toBe("revoked");
  row.invite!.revokedAt = null;
  row.invite!.status = "REDEEMED";
  expect(plan(row)).toBe("redeemed");
  row.invite!.status = "PENDING";
  row.invite!.eventSponsorId = "other-link";
  expect(plan(row)).toBe("blocked");
});

it("fences another retry, a replacement link and erasure independently", () => {
  const row = recipient();
  const first = deliveryFence(row);
  row.deliveryState = "SENDING";
  row.deliveryClaimedAt = now;
  expect(deliveryFence(row)).not.toEqual(first);
  const won = deliveryFence(row);
  row.deliveryClaimedAt = old;
  expect(deliveryFence(row)).not.toEqual(won);
  row.deliveryClaimedAt = now;
  row.inviteId = "other";
  expect(deliveryFence(row)).not.toEqual(won);
  row.inviteId = "invite";
  row.email = "erased@example.invalid";
  expect(deliveryFence(row)).not.toEqual(won);
});

it("allows an approved shared community tier without relaxing the event sponsorship scope", () => {
  const row = recipient();
  const link = row.application.eventSponsor;
  if (!link) throw new Error("fixture");
  link.tier.eventId = null;
  expect(plan(row)).toBe("retry");
  row.deliveryState = "QUEUED";
  row.invite = null;
  row.inviteId = null;
  expect(plan(row)).toBe("resume");
  link.tier.eventId = "B";
  expect(plan(row)).toBe("blocked");
  link.tier.eventId = null;
  link.eventId = "B";
  expect(plan(row)).toBe("blocked");
  link.eventId = "A";
  link.tier.price = 1;
  expect(plan(row)).toBe("blocked");
});
