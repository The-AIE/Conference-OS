/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  event: vi.fn(),
  access: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: mocks.event } } }));
vi.mock("@/lib/event-member", () => ({
  requireEventMemberAction: mocks.access,
}));
vi.mock("@/lib/crm/sponsor-invoice", () => ({
  saveSponsorInvoice: mocks.save,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));
import { saveSponsorInvoiceAction } from "../../src/app/(admin)/organizer/events/[slug]/sponsorship/invoice-actions";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.event.mockResolvedValue({ id: "event" });
  mocks.access.mockResolvedValue({ clerkUserId: "authenticated-organizer" });
});
it("requires event management and uses authenticated actor, never a supplied actor", async () => {
  expect(
    await saveSponsorInvoiceAction("event", "summit", "deal", {
      invoiceSentDate: "2026-12-17",
    }),
  ).toEqual({ success: true });
  expect(mocks.access).toHaveBeenCalledWith("event", "event:manage", { linkIdentity: false });
  expect(mocks.save).toHaveBeenCalledWith(
    "event",
    "deal",
    "authenticated-organizer",
    { invoiceSentDate: "2026-12-17", invoiceReference: null },
  );
});
it.each(["denied", "missing", "throws", "invalid", "mismatched-slug"])(
  "%s writes and refreshes nothing",
  async (mode) => {
    if (mode === "denied") mocks.access.mockResolvedValue(null);
    if (mode === "mismatched-slug")
      mocks.event.mockResolvedValue({ id: "other" });
    if (mode === "missing") mocks.event.mockResolvedValue(null);
    if (mode === "throws")
      mocks.access.mockRejectedValue(new Error("private auth detail"));
    const result = await saveSponsorInvoiceAction("event", "summit", "deal", {
      invoiceSentDate: mode === "invalid" ? "2026-02-30" : "2026-12-17",
    });
    expect(result).toEqual({
      success: false,
      error:
        mode === "invalid"
          ? "Enter a valid invoice date (YYYY-MM-DD) and a reference of at most 120 characters."
          : "Unable to save invoice tracking.",
    });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  },
);
