/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { sponsorInvoiceInput } from "@/lib/crm/sponsor-invoice-input";
import { saveSponsorInvoice } from "@/lib/crm/sponsor-invoice";
const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { $transaction: mocks.transaction } }));
const previous = {
  invoiceSentDate: new Date("2026-12-01T00:00:00Z"),
  invoiceReference: "old",
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.findFirst.mockResolvedValue(previous);
  mocks.update.mockImplementation(async ({ data }) => data);
  mocks.transaction.mockImplementation(async (fn) =>
    fn({
      eventSponsor: { findFirst: mocks.findFirst, update: mocks.update },
      crmActivity: { create: mocks.create },
    }),
  );
});
describe("sponsor invoice input", () => {
  it.each([
    "2026-02-29",
    "2024-02-30",
    "2026-04-31",
    "2026-13-01",
    "2026-00-01",
    "2026-01-00",
    "0000-01-01",
    "2026-1-01",
    "2026-01-1",
    " 2026-01-01",
    "2026-01-01 ",
    "2026-01-01T00:00:00Z",
    "",
  ])("rejects %s", (invoiceSentDate) => {
    expect(sponsorInvoiceInput.safeParse({ invoiceSentDate }).success).toBe(
      false,
    );
  });
  it("accepts leap days, trims only the outside and counts Unicode code points", () => {
    expect(
      sponsorInvoiceInput.parse({
        invoiceSentDate: "2024-02-29",
        invoiceReference: "  A  😀 e\u0301  ",
      }),
    ).toEqual({
      invoiceSentDate: "2024-02-29",
      invoiceReference: "A  😀 e\u0301",
    });
    expect(
      sponsorInvoiceInput.parse({
        invoiceSentDate: "2026-12-01",
        invoiceReference: "😀".repeat(120),
      }).invoiceReference,
    ).toBe("😀".repeat(120));
    expect(
      sponsorInvoiceInput.safeParse({
        invoiceSentDate: "2026-12-01",
        invoiceReference: "😀".repeat(121),
      }).success,
    ).toBe(false);
    expect(
      sponsorInvoiceInput.parse({
        invoiceSentDate: "2026-12-01",
        invoiceReference: "  ",
      }).invoiceReference,
    ).toBeNull();
    expect(
      sponsorInvoiceInput.parse({ invoiceSentDate: "2026-12-01" })
        .invoiceReference,
    ).toBeNull();
  });
  it.each(["paid", "pipelineStage", "actorClerkId"])(
    "rejects injected %s",
    (field) => {
      expect(
        sponsorInvoiceInput.safeParse({
          invoiceSentDate: "2026-12-01",
          [field]: true,
        }).success,
      ).toBe(false);
    },
  );
});
describe("invoice persistence and exact history", () => {
  it.each([
    [null, null, "2026-12-02", "new", "Sponsor invoice sent recorded"],
    [
      previous.invoiceSentDate,
      "old",
      "2026-12-03",
      "edited",
      "Sponsor invoice sent updated",
    ],
    [
      previous.invoiceSentDate,
      "old",
      null,
      null,
      "Sponsor invoice sent cleared",
    ],
  ])(
    "records set/edit/clear without payment or pipeline writes",
    async (oldDate, oldRef, date, ref, summary) => {
      mocks.findFirst.mockResolvedValue({
        invoiceSentDate: oldDate,
        invoiceReference: oldRef,
      });
      await saveSponsorInvoice("event", "deal", "organizer", {
        invoiceSentDate: date,
        invoiceReference: ref,
      });
      expect(mocks.findFirst).toHaveBeenCalledWith({
        where: { id: "deal", eventId: "event" },
        select: { invoiceSentDate: true, invoiceReference: true },
      });
      expect(mocks.update).toHaveBeenCalledWith({
        where: { id: "deal", eventId: "event" },
        data: {
          invoiceSentDate: date ? new Date(`${date}T00:00:00Z`) : null,
          invoiceReference: ref,
        },
        select: { id: true },
      });
      const activity = mocks.create.mock.calls[0][0].data;
      expect(activity).toEqual({
        eventId: "event",
        subjectKind: "EVENT_SPONSOR",
        subjectKindKey: "event_sponsor",
        subjectId: "deal",
        kind: "invoice_sent",
        summary,
        actorClerkId: "organizer",
        payload: {
          previousInvoiceSentDate: oldDate ? "2026-12-01" : null,
          previousInvoiceReference: oldRef,
          invoiceSentDate: date,
          invoiceReference: ref,
        },
      });
      expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: "Serializable",
      });
    },
  );
  it("foreign or missing deals write nothing", async () => {
    mocks.findFirst.mockResolvedValue(null);
    await expect(
      saveSponsorInvoice("event", "foreign", "organizer", {
        invoiceSentDate: "2026-12-01",
      }),
    ).rejects.toThrow("Sponsorship not found");
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("invalid input cannot enter a transaction", async () => {
    await expect(
      saveSponsorInvoice("event", "deal", "organizer", {
        invoiceSentDate: "2026-02-30",
      }),
    ).rejects.toThrow();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});
