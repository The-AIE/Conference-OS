/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import type * as Referral from "@/lib/referral";
const mocks = vi.hoisted(() => ({ raw: "", reset: false, set: vi.fn(), count: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: mocks.raw }),
  cookies: async () => ({
    get: (name: string) => name === "__Host-cos_consent_reset" ? (mocks.reset ? { value: "1" } : undefined) : { value: "partner" },
    set: mocks.set,
  }),
}));
vi.mock("@/lib/auth", () => ({ getCurrentSubject: async () => null }));
vi.mock("@/lib/referral", async (original) => ({
  ...await original<typeof Referral>(), recordReferralClick: mocks.count,
}));
import { captureReferralClickFromRequest, readReferralCookieCode } from "@/lib/referral-click-server";
beforeEach(() => { vi.clearAllMocks(); mocks.reset = false; mocks.count.mockResolvedValue({ counted: true }); });
it.each(["", "marketing-consent=granted", "__Host-cos_consent=denied", "__Host-cos_consent=unknown"])("does not read or write referral attribution without consent: %s (#529)", async (raw) => {
  mocks.raw = raw;
  await captureReferralClickFromRequest({ refParam: "partner" });
  expect(await readReferralCookieCode()).toBeNull();
  expect(mocks.count).not.toHaveBeenCalled();
  expect(mocks.set).not.toHaveBeenCalled();
});
it("ignores old referral cookies until acceptance resets history (#529)", async () => {
  mocks.raw = "__Host-cos_consent=granted"; mocks.reset = true;
  await captureReferralClickFromRequest({ refParam: "partner" });
  expect(await readReferralCookieCode()).toBeNull();
  expect(mocks.count).not.toHaveBeenCalled();
  expect(mocks.set).not.toHaveBeenCalled();
});
it("permits consented referral capture and credit after reset (#529)", async () => {
  mocks.raw = "__Host-cos_consent=granted";
  await captureReferralClickFromRequest({ refParam: "partner" });
  expect(await readReferralCookieCode()).toBe("PARTNER");
  expect(mocks.count).toHaveBeenCalledWith({ code: "PARTNER", alreadyCounted: true, visitorClerkId: null });
  expect(mocks.set).toHaveBeenCalledWith("cos_ref_counted", "PARTNER", expect.objectContaining({ maxAge: 86400 }));
});
