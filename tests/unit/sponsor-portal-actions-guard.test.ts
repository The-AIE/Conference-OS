/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — sponsor portal mutations must await
 * requireAuthOrDemoEventSponsor before any sponsorship read or write.
 * Demo preview is read-only. A signed-in caller who does not own the
 * sponsorship does not receive that row and does not reach the mutation.
 */
import type * as DemoGuard from "@/lib/demo-mode-guard";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DemoModeMutationError } from "@/lib/demo-mode-guard";

const mocks = vi.hoisted(() => ({
  requireAuthOrDemoEventSponsor: vi.fn(),
  getCurrentUserOrTestIdentity: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  eventSponsorFindFirst: vi.fn(),
  sponsorAccessForUser: vi.fn(),
  setBenefitStatus: vi.fn(),
  holdBooth: vi.fn(),
  confirmBooth: vi.fn(),
  releaseBooth: vi.fn(),
  purchaseAddOn: vi.fn(),
  upsertVirtualBooth: vi.fn(),
  addOffer: vi.fn(),
  deleteOffer: vi.fn(),
  addAsset: vi.fn(),
  deleteAsset: vi.fn(),
  allocateCompTickets: vi.fn(),
  revokeCompTicket: vi.fn(),
  markCompTicketSent: vi.fn(),
  boothFindUnique: vi.fn(),
  offerFindUnique: vi.fn(),
  assetFindUnique: vi.fn(),
  compFindUnique: vi.fn(),
  discloseConsenteeAttendees: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
}));

vi.mock("@/lib/sponsor-access", () => ({ sponsorAccessForUser: mocks.sponsorAccessForUser }));
vi.mock("@/lib/auth", () => ({
  requireAuthOrDemoEventSponsor: mocks.requireAuthOrDemoEventSponsor,
}));

vi.mock("@/lib/test-mode-server", () => ({
  getCurrentUserOrTestIdentity: mocks.getCurrentUserOrTestIdentity,
}));

vi.mock("@/lib/demo-mode-guard", async importOriginal => ({
  ...await importOriginal<typeof DemoGuard>(),
  assertNotDemoEvent: mocks.assertNotDemoEvent,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eventSponsor: {
      findUnique: mocks.eventSponsorFindUnique,
      findFirst: mocks.eventSponsorFindFirst,
    },
    boothSpace: { findUnique: mocks.boothFindUnique },
    virtualBoothOffer: { findUnique: mocks.offerFindUnique },
    virtualBoothAsset: { findUnique: mocks.assetFindUnique },
    sponsorCompTicket: { findUnique: mocks.compFindUnique, findFirst: mocks.compFindUnique },
  },
}));

vi.mock("@/lib/services/sponsorship", () => ({
  setBenefitStatus: mocks.setBenefitStatus,
  holdBooth: mocks.holdBooth,
  confirmBooth: mocks.confirmBooth,
  releaseBooth: mocks.releaseBooth,
  purchaseAddOn: mocks.purchaseAddOn,
  upsertVirtualBooth: mocks.upsertVirtualBooth,
  addOffer: mocks.addOffer,
  deleteOffer: mocks.deleteOffer,
  addAsset: mocks.addAsset,
  deleteAsset: mocks.deleteAsset,
  allocateCompTickets: mocks.allocateCompTickets,
  revokeCompTicket: mocks.revokeCompTicket,
  markCompTicketSent: mocks.markCompTicketSent,
}));

vi.mock("@/lib/sponsor-consent", () => ({
  discloseConsenteeAttendees: mocks.discloseConsenteeAttendees,
  consentedAttendeesToCsv: vi.fn(() => "csv"),
}));

vi.mock("@/lib/sponsor-consent-server", () => ({
  resolveConsentSourceIp: mocks.resolveConsentSourceIp,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  addAssetAction,
  addOfferAction,
  allocateCompTicketsAction,
  claimAddOnAction,
  confirmBoothAction,
  deleteAssetAction,
  deleteOfferAction,
  discloseConsenteeAttendeesAction,
  holdBoothAction,
  markCompTicketSentAction,
  releaseMyBoothAction,
  revokeCompTicketAction,
  saveVirtualBoothAction,
  toggleBenefitAction,
} from "../../src/app/(public)/sponsor/[eventSponsorId]/actions";

const ID = "es_1";

const calls: Array<{ name: string; order: number }> = [];
let tick = 0;

function stamp(name: string) {
  tick += 1;
  calls.push({ name, order: tick });
}

const denied = new Error("NEXT_REDIRECT");

const actions: Array<{ name: string; call: () => Promise<unknown> }> = [
  { name: "toggleBenefitAction", call: () => toggleBenefitAction(ID, "benefit_1", true) },
  { name: "holdBoothAction", call: () => holdBoothAction(ID, "booth_1") },
  { name: "confirmBoothAction", call: () => confirmBoothAction(ID, "booth_1") },
  { name: "releaseMyBoothAction", call: () => releaseMyBoothAction(ID, "booth_1") },
  { name: "claimAddOnAction", call: () => claimAddOnAction(ID, "addon_1") },
  {
    name: "saveVirtualBoothAction",
    call: () => saveVirtualBoothAction(ID, { headline: "Hello" }),
  },
  {
    name: "addOfferAction",
    call: () => addOfferAction(ID, { title: "Offer", url: "https://example.com/o" }),
  },
  { name: "deleteOfferAction", call: () => deleteOfferAction(ID, "offer_1") },
  {
    name: "addAssetAction",
    call: () => addAssetAction(ID, { kind: "LINK", url: "https://example.com/a" }),
  },
  { name: "deleteAssetAction", call: () => deleteAssetAction(ID, "asset_1") },
  {
    name: "allocateCompTicketsAction",
    call: () => allocateCompTicketsAction(ID, { ticketTypeId: "tt_1", count: 1 }),
  },
  { name: "revokeCompTicketAction", call: () => revokeCompTicketAction(ID, "comp_1") },
  { name: "markCompTicketSentAction", call: () => markCompTicketSentAction(ID, "comp_1") },
  { name: "discloseConsenteeAttendeesAction", call: () => discloseConsenteeAttendeesAction(ID) },
];

function prismaTouched() {
  return (
    mocks.eventSponsorFindUnique.mock.calls.length +
    mocks.eventSponsorFindFirst.mock.calls.length +
    mocks.boothFindUnique.mock.calls.length +
    mocks.offerFindUnique.mock.calls.length +
    mocks.assetFindUnique.mock.calls.length +
    mocks.compFindUnique.mock.calls.length +
    mocks.setBenefitStatus.mock.calls.length +
    mocks.holdBooth.mock.calls.length +
    mocks.confirmBooth.mock.calls.length +
    mocks.releaseBooth.mock.calls.length +
    mocks.purchaseAddOn.mock.calls.length +
    mocks.upsertVirtualBooth.mock.calls.length +
    mocks.addOffer.mock.calls.length +
    mocks.deleteOffer.mock.calls.length +
    mocks.addAsset.mock.calls.length +
    mocks.deleteAsset.mock.calls.length +
    mocks.allocateCompTickets.mock.calls.length +
    mocks.revokeCompTicket.mock.calls.length +
    mocks.markCompTicketSent.mock.calls.length +
    mocks.discloseConsenteeAttendees.mock.calls.length +
    mocks.sponsorAccessForUser.mock.calls.length
  );
}

describe("sponsor portal mutation guard (#387)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    tick = 0;
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.getCurrentUserOrTestIdentity.mockResolvedValue({
      id: "user_1",
      email: "owner@example.com",
      role: "sponsor",
    });
    mocks.sponsorAccessForUser.mockImplementation(async () => {
      stamp("sponsorAccessForUser");
      return [{ id: ID, sponsorId: "sponsor_1", eventId: "event_1" }];
    });
    mocks.eventSponsorFindFirst.mockImplementation(async () => {
      stamp("eventSponsor.findFirst");
      return {
        id: ID,
        sponsorId: "sponsor_1",
        event: { id: "event_1", slug: "summit" },
        sponsor: { id: "sponsor_1" },
        tier: null,
      };
    });
    mocks.eventSponsorFindUnique.mockImplementation(async () => {
      stamp("eventSponsor.findUnique");
      return null;
    });
    mocks.setBenefitStatus.mockImplementation(async () => {
      stamp("setBenefitStatus");
    });
    mocks.requireAuthOrDemoEventSponsor.mockImplementation(async () => {
      stamp("guard");
      return { mode: "user", readOnly: false, userId: "user_1" };
    });
  });

  it.each(actions)(
    "$name refuses when the sponsor gate denies, before any database or mutation call",
    async ({ call }) => {
      mocks.requireAuthOrDemoEventSponsor.mockRejectedValue(denied);
      let error: unknown;
      try {
        await call();
      } catch (caught) {
        error = caught;
      }
      expect(prismaTouched(), "database or mutation ran before the gate denied").toBe(0);
      expect(error).toBe(denied);
    },
  );

  it.each(actions)(
    "$name refuses a demo preview before any database or mutation call",
    async ({ call }) => {
      mocks.requireAuthOrDemoEventSponsor.mockResolvedValue({
        mode: "demo",
        readOnly: true,
        userId: null,
      });
      await expect(call()).resolves.toEqual({
        success: false,
        error: "Demo preview cannot change this sponsorship.",
      });
      expect(prismaTouched()).toBe(0);
    },
  );

  it.each(actions)("$name rechecks access even when another sponsorship at the same company remains active", async ({ call }) => {
    mocks.sponsorAccessForUser.mockResolvedValueOnce([
      { id: "other", sponsorId: "sponsor_1", eventId: "other_event" },
    ]);
    await expect(call()).resolves.toMatchObject({ success: false });
    expect(mocks.sponsorAccessForUser).toHaveBeenCalledWith("user_1", "owner@example.com", { id: ID });
    expect(prismaTouched()).toBe(1); // Only the access lookup.
    expect(mocks.discloseConsenteeAttendees).not.toHaveBeenCalled();
  });

  const passActions = actions.filter(action => action.name.includes("CompTicket"));
  it("covers all three legacy pass commands", () => {
    expect(passActions.map(a => a.name)).toEqual([
      "allocateCompTicketsAction", "revokeCompTicketAction", "markCompTicketSentAction",
    ]);
  });

  it.each(passActions)("$name binds the session before even an admin read", async ({ call }) => {
    mocks.getCurrentUserOrTestIdentity.mockResolvedValueOnce({ id: "different", role: "admin" });
    await expect(call()).resolves.toMatchObject({ success: false });
    expect(mocks.getCurrentUserOrTestIdentity).toHaveBeenCalledOnce();
    expect(prismaTouched()).toBe(0);
  });

  it.each(passActions)("$name keeps a signed-in admin off a demo event", async ({ call }) => {
    mocks.getCurrentUserOrTestIdentity.mockResolvedValueOnce({ id: "user_1", role: "admin" });
    mocks.eventSponsorFindUnique.mockResolvedValueOnce({ id: ID, event: { id: "event_1", slug: "demo" } });
    mocks.assertNotDemoEvent.mockRejectedValueOnce(new DemoModeMutationError());
    await expect(call()).resolves.toMatchObject({ success: false });
    expect(mocks.assertNotDemoEvent).toHaveBeenCalledWith("event_1");
    expect(prismaTouched()).toBe(1);
  });

  it.each(passActions)("$name preserves a matching sponsor session", async ({ call }) => {
    mocks.compFindUnique.mockResolvedValue({ id: "comp_1" });
    mocks.allocateCompTickets.mockResolvedValue({ seats: [], usage: { remaining: 0 } });
    await expect(call()).resolves.toMatchObject({ success: true });
    expect(mocks.assertNotDemoEvent).toHaveBeenCalledWith("event_1");
    expect(mocks.allocateCompTickets.mock.calls.length + mocks.revokeCompTicket.mock.calls.length +
      mocks.markCompTicketSent.mock.calls.length).toBe(1);
  });

  it("awaits the gate before loading the owned sponsorship, and does not write for a non-owner", async () => {
    mocks.sponsorAccessForUser.mockImplementation(async () => {
      stamp("sponsorAccessForUser");
      return [];
    });

    const result = await toggleBenefitAction(ID, "benefit_1", true);

    expect(result).toEqual({
      success: false,
      error: "You do not have access to this sponsorship.",
    });
    expect(calls.map((call) => call.name)).toEqual(["guard", "sponsorAccessForUser"]);
    expect(mocks.eventSponsorFindFirst).not.toHaveBeenCalled();
    expect(mocks.eventSponsorFindUnique).not.toHaveBeenCalled();
    expect(mocks.setBenefitStatus).not.toHaveBeenCalled();
  });

  it("loads only the caller's sponsorship and writes only after that load", async () => {
    const result = await toggleBenefitAction(ID, "benefit_1", true);

    expect(result).toEqual({ success: true });
    expect(calls.map((call) => call.name)).toEqual([
      "guard",
      "sponsorAccessForUser",
      "eventSponsor.findFirst",
      "setBenefitStatus",
    ]);
    expect(mocks.eventSponsorFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ID, sponsorId: "sponsor_1", eventId: "event_1" },
      }),
    );
    expect(mocks.requireAuthOrDemoEventSponsor).toHaveBeenCalledWith(
      ID,
      `/sponsor/${ID}`,
    );
  });
});
