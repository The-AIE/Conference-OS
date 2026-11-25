/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — partner onboarding wizard actions must await
 * requirePageActor before loadOnboardingWizard or any sponsor write.
 * An unsigned caller is refused with the existing sign-in result.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  loadOnboardingWizard: vi.fn(),
  saveWizardStep: vi.fn(),
  sponsorUpdate: vi.fn(),
  eventSponsorUpdate: vi.fn(),
  addOrgPartnerContact: vi.fn(),
  updateOrgPartnerContact: vi.fn(),
  deleteOrgPartnerContact: vi.fn(),
  recordActivity: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requirePageActor: mocks.requirePageActor,
}));

vi.mock("@/lib/partner-onboarding-server", () => ({
  loadOnboardingWizard: mocks.loadOnboardingWizard,
  saveWizardStep: mocks.saveWizardStep,
}));

vi.mock("@/lib/org-partner-contacts", () => ({
  addOrgPartnerContact: mocks.addOrgPartnerContact,
  updateOrgPartnerContact: mocks.updateOrgPartnerContact,
  deleteOrgPartnerContact: mocks.deleteOrgPartnerContact,
}));

vi.mock("@/lib/activity-write-server", () => ({
  recordActivity: mocks.recordActivity,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    sponsor: { update: mocks.sponsorUpdate },
    eventSponsor: { update: mocks.eventSponsorUpdate },
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

import {
  addOnboardingContactAction,
  advanceOnboardingStepAction,
  completeOnboardingAction,
  deleteOnboardingContactAction,
  saveOnboardingLogoAction,
  saveOnboardingProfileAction,
  updateOnboardingContactAction,
} from "../../src/app/(public)/sponsor/onboarding/wizard-actions";

const INVITE = "inv_1";
const denied = new Error("NEXT_REDIRECT");

const calls: string[] = [];

const actions: Array<{ name: string; call: () => Promise<unknown> }> = [
  {
    name: "saveOnboardingProfileAction",
    call: () =>
      saveOnboardingProfileAction(INVITE, {
        companyName: "Northstar",
        website: "",
        description: "",
      }),
  },
  {
    name: "addOnboardingContactAction",
    call: () =>
      addOnboardingContactAction(INVITE, {
        name: "Ada",
        email: "ada@example.com",
        role: "Lead",
        isPrimary: true,
      }),
  },
  {
    name: "updateOnboardingContactAction",
    call: () =>
      updateOnboardingContactAction(INVITE, "contact_1", {
        name: "Ada",
        email: "ada@example.com",
        role: "Lead",
        isPrimary: true,
      }),
  },
  {
    name: "deleteOnboardingContactAction",
    call: () => deleteOnboardingContactAction(INVITE, "contact_1"),
  },
  {
    name: "saveOnboardingLogoAction",
    call: () => saveOnboardingLogoAction(INVITE, ""),
  },
  {
    name: "advanceOnboardingStepAction",
    call: () => advanceOnboardingStepAction(INVITE, "profile"),
  },
  {
    name: "completeOnboardingAction",
    call: () => completeOnboardingAction(INVITE),
  },
];

function writesTouched() {
  return (
    mocks.loadOnboardingWizard.mock.calls.length +
    mocks.saveWizardStep.mock.calls.length +
    mocks.sponsorUpdate.mock.calls.length +
    mocks.eventSponsorUpdate.mock.calls.length +
    mocks.addOrgPartnerContact.mock.calls.length +
    mocks.updateOrgPartnerContact.mock.calls.length +
    mocks.deleteOrgPartnerContact.mock.calls.length +
    mocks.recordActivity.mock.calls.length
  );
}

describe("sponsor onboarding wizard guard (#387)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    mocks.requirePageActor.mockImplementation(async () => {
      calls.push("guard");
      return {
        id: "user_1",
        email: "ada@example.com",
        verifiedEmails: ["ada@example.com"],
        firstName: "Ada",
        lastName: "Lovelace",
        imageUrl: null,
        role: "sponsor",
      };
    });
    mocks.loadOnboardingWizard.mockImplementation(async () => {
      calls.push("load");
      return null;
    });
  });

  it.each(actions)(
    "$name refuses a signed-out caller before the invite is loaded",
    async ({ call }) => {
      mocks.requirePageActor.mockRejectedValue(denied);
      await expect(call()).resolves.toEqual({
        success: false,
        error: "Sign in to continue onboarding.",
      });
      expect(writesTouched()).toBe(0);
    },
  );

  it.each(actions)(
    "$name loads the invite only after requirePageActor",
    async ({ call }) => {
      await call();
      expect(calls[0]).toBe("guard");
      expect(calls[1]).toBe("load");
      expect(mocks.requirePageActor).toHaveBeenCalledWith(
        `/sponsor/onboarding/${INVITE}`,
      );
    },
  );

  it("does not write the sponsor row when the session email is not the invite", async () => {
    mocks.loadOnboardingWizard.mockImplementation(async () => {
      calls.push("load");
      return {
        status: "PENDING",
        email: "other@example.com",
        sponsorId: "sponsor_other",
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
        contactPhone: "555-0100",
      };
    });

    const result = await saveOnboardingProfileAction(INVITE, {
      companyName: "Northstar",
      website: "",
      description: "",
    });

    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("555-0100");
    expect(mocks.sponsorUpdate).not.toHaveBeenCalled();
    expect(calls.map((name) => name)).toEqual(["guard", "load"]);
  });

  it("updates only the bound sponsor after the gate and returns no person fields", async () => {
    mocks.loadOnboardingWizard.mockImplementation(async () => {
      calls.push("load");
      return {
        status: "REDEEMED",
        email: "ada@example.com",
        sponsorId: "sponsor_1",
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
        eventSponsorId: null,
        contactPhone: "555-0199",
      };
    });
    mocks.sponsorUpdate.mockResolvedValue({});
    mocks.saveWizardStep.mockResolvedValue(undefined);

    const result = await saveOnboardingProfileAction(INVITE, {
      companyName: "Northstar",
      website: "",
      description: "A partner",
    });

    expect(result).toEqual({ success: true });
    expect(calls).toEqual(["guard", "load"]);
    expect(mocks.sponsorUpdate).toHaveBeenCalledWith({
      where: { id: "sponsor_1" },
      data: {
        companyName: "Northstar",
        website: null,
        description: "A partner",
      },
    });
    expect(mocks.sponsorUpdate.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.requirePageActor.mock.invocationCallOrder[0],
    );
  });
});
