/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#387 — partner onboarding wizard actions must await
 * requirePageActor before loadOnboardingWizard or any sponsor write.
 * An unsigned caller is refused with the existing sign-in result.
 */
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import type * as OnboardingModule from "@/lib/partner-onboarding-server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  log: vi.fn(),
  inTransaction: false,
  attempts: 0,
  commitFailures: 0,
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

vi.mock("@/lib/logger", () => ({ createLogger: () => ({ warn: mocks.log, error: mocks.log }) }));

vi.mock("@/lib/auth", () => ({
  requirePageActor: mocks.requirePageActor,
}));

vi.mock("@/lib/partner-onboarding-server", async (original) => ({
  ...await original<typeof OnboardingModule>(),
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

vi.mock("@/lib/db", () => {
  const tx = {
    auditLog: { findMany: async () => [] },
    partnerOnboardingInvite: { findUnique: mocks.loadOnboardingWizard },
    sponsor: { update: mocks.sponsorUpdate },
    eventSponsor: { update: mocks.eventSponsorUpdate },
  };
  return { prisma: { $transaction: async (run: (db: typeof tx) => unknown, options: unknown) => {
    expect(options).toEqual({ isolationLevel: "Serializable" });
    mocks.inTransaction = true;
    try {
      mocks.attempts++;
      const result = await run(tx);
      if (mocks.commitFailures-- > 0) throw new Prisma.PrismaClientKnownRequestError("private conflict detail", { code: "P2034", clientVersion: "test" });
      return result;
    } finally { mocks.inTransaction = false; }
  } } };
});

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
        clerkUserId: "user_1",
        completedAt: null, revokedAt: null, wizardStep: "profile",
        sponsor: { id: "sponsor_1", clerkUserId: "user_1", contactEmail: "ada@example.com", contacts: [] },
        eventSponsorId: "es_1",
        eventSponsor: { id: "es_1", sponsorId: "sponsor_1", eventId: "event_1" },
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

const bound = () => ({
  id: INVITE, status: "REDEEMED", clerkUserId: "user_1", email: " ADA@example.com ",
  sponsorId: "sponsor_1", eventSponsorId: "es_1", expiresAt: new Date("2099-01-01"),
  completedAt: null, revokedAt: null, wizardStep: "profile",
  sponsor: { id: "sponsor_1", clerkUserId: "user_1", companyName: "Northstar", contactEmail: "ada@example.com", contacts: [] },
  eventSponsor: { id: "es_1", sponsorId: "sponsor_1", eventId: "event_1" },
});
describe("bound onboarding grant (#532)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveWizardStep.mockReset();
    mocks.requirePageActor.mockResolvedValue({ id: "user_1", email: "ada@example.com", role: "sponsor" });
    mocks.addOrgPartnerContact.mockResolvedValue({ warning: null });
    mocks.updateOrgPartnerContact.mockResolvedValue({ warning: null });
  });
  const invalid = [
    { status: "PENDING" }, { status: "EXPIRED" }, { status: "REVOKED" },
    { expiresAt: new Date(0) }, { completedAt: new Date() }, { wizardStep: "complete" },
    { revokedAt: new Date() }, { clerkUserId: "other" }, { email: "other@example.com" },
    { sponsor: { id: "sponsor_1", clerkUserId: "user_1", contactEmail: "removed@example.com", contacts: [] } },
    { sponsor: { id: "sponsor_1", clerkUserId: "user_1", contactEmail: "ada@example.com", contacts: [{ email: "replacement@example.com" }] } },
    { eventSponsor: { id: "es_1", sponsorId: "other", eventId: "event_1" } },
    { eventSponsor: { id: "other_event_sponsor", sponsorId: "sponsor_1", eventId: "other_event" } },
  ];
  it.each(actions.flatMap(action => invalid.map(override => ({ ...action, override }))))("$name rejects invalid binding $override without writes", async ({ call, override }) => {
      mocks.loadOnboardingWizard.mockResolvedValue({ ...bound(), ...override });
      expect(await call()).toEqual({ success: false, error: "This onboarding session is unavailable." });
      expect(writesTouched()).toBe(mocks.loadOnboardingWizard.mock.calls.length);
  });
  it.each(actions)("$name accepts the current redeemed bound contact", async ({ call }) => {
    mocks.loadOnboardingWizard.mockResolvedValue(bound());
    expect(await call()).toMatchObject({ success: true });
  });
  it("logo writes target only the invite sponsor and event-sponsor", async () => {
    mocks.loadOnboardingWizard.mockResolvedValue(bound());
    expect(await saveOnboardingLogoAction(INVITE, "https://example.com/logo.png")).toEqual({ success: true });
    expect(mocks.sponsorUpdate).toHaveBeenCalledWith({ where: { id: "sponsor_1" }, data: { logoUrl: "https://example.com/logo.png" } });
    expect(mocks.eventSponsorUpdate).toHaveBeenCalledWith({ where: { id: "es_1" }, data: { logoUrl: "https://example.com/logo.png" } });
  });
  it("completion is terminal for subsequent calls", async () => {
    const invite = bound();
    mocks.loadOnboardingWizard.mockResolvedValue(invite);
    mocks.saveWizardStep.mockImplementation(async (_id, step) => { invite.wizardStep = step; });
    expect(await completeOnboardingAction(INVITE)).toEqual({ success: true });
    expect(mocks.recordActivity.mock.calls[0][0].summary).toBe("Partner onboarding completed");
    expect(await saveOnboardingProfileAction(INVITE, { companyName: "Other", website: "", description: "" })).toMatchObject({ success: false });
    expect(mocks.sponsorUpdate).not.toHaveBeenCalled();
  });
});

it("wizard writes run inside a serializable authorization transaction", async () => {
  mocks.requirePageActor.mockResolvedValue({ id: "user_1", email: "ada@example.com", role: "sponsor" });
  mocks.loadOnboardingWizard.mockResolvedValue(bound());
  mocks.sponsorUpdate.mockImplementation(async () => { expect(mocks.inTransaction).toBe(true); });
  expect(await saveOnboardingProfileAction(INVITE, { companyName: "Northstar", website: "", description: "" })).toEqual({ success: true });
});


describe("onboarding commit retries (#429)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.attempts = 0;
    mocks.commitFailures = 1;
    mocks.requirePageActor.mockResolvedValue({ id: "user_1", email: "ada@example.com", role: "sponsor" });
    mocks.loadOnboardingWizard.mockImplementation(async () => bound());
    mocks.saveWizardStep.mockReset();
    mocks.addOrgPartnerContact.mockResolvedValue({ warning: null });
    mocks.updateOrgPartnerContact.mockResolvedValue({ warning: null });
    vi.mocked(revalidatePath).mockImplementation(() => { expect(mocks.inTransaction).toBe(false); });
  });
  it.each(actions)("$name invalidates each path only once after retried commit", async ({ name, call }) => {
    expect(await call()).toMatchObject({ success: true });
    expect(mocks.attempts).toBe(2);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual(name === "completeOnboardingAction"
      ? [[`/sponsor/onboarding/${INVITE}`], ["/sponsor"]] : [[`/sponsor/onboarding/${INVITE}`]]);
  });
  it.each(actions)("$name returns its fixed unavailable error after three conflicts", async ({ call }) => {
    mocks.commitFailures = 3;
    expect(await call()).toEqual({ success: false, error: "This onboarding session is unavailable." });
    expect(mocks.attempts).toBe(3);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});


it('completion activity failure emits only a safe classification after rollback', async () => {
  vi.clearAllMocks();
  mocks.commitFailures = 0;
  mocks.requirePageActor.mockResolvedValue({ id: 'user_1', email: 'ada@example.com', role: 'sponsor' });
  mocks.loadOnboardingWizard.mockResolvedValue(bound());
  const error = new Error('SENTINEL_PRIVATE_DATABASE ada@example.com inv_1');
  error.name = 'subject-controlled-name';
  mocks.recordActivity.mockRejectedValueOnce(error);
  expect(await completeOnboardingAction(INVITE)).toEqual({ success: false, error: 'This onboarding session is unavailable.' });
  expect(mocks.inTransaction).toBe(false);
  expect(mocks.log.mock.calls).toEqual([['Onboarding action failed', { errorClass: 'Error' }]]);
  expect(revalidatePath).not.toHaveBeenCalled();
});
