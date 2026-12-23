/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
const mocks = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/sponsorship/invoice-actions",
  () => ({ saveSponsorInvoiceAction: mocks.save }),
);
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/sponsorship/actions",
  () => ({}),
);
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/sponsorship/invite-actions",
  () => ({}),
);
import SponsorInvoiceEditor from "@/components/organizer/sponsor-invoice-editor";
import { SponsorsTab } from "../../src/app/(admin)/organizer/events/[slug]/sponsorship/components/sponsors-tab";
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
it("defaults to browser calendar components, then sends edited values and atomically clears", async () => {
  // Browser local date differs from the UTC date; never default using toISOString.
  vi.spyOn(Date.prototype, "getFullYear").mockReturnValue(2026);
  vi.spyOn(Date.prototype, "getMonth").mockReturnValue(11);
  vi.spyOn(Date.prototype, "getDate").mockReturnValue(16);
  mocks.save.mockResolvedValue({ success: true });
  const props = {
    eventId: "event",
    slug: "summit",
    eventSponsorId: "deal",
    invoiceSentDate: null as string | null,
    invoiceReference: null as string | null,
  };
  const view = render(createElement(SponsorInvoiceEditor, props));
  expect(
    (screen.getByLabelText("Invoice sent date") as HTMLInputElement).value,
  ).toBe("2026-12-16");
  fireEvent.change(screen.getByLabelText("Invoice sent date"), {
    target: { value: "2024-02-29" },
  });
  fireEvent.change(
    screen.getByLabelText("Invoice reference (optional, up to 120 characters)"),
    { target: { value: " invoice 😀 " } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Save invoice tracking" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe(
      "Invoice tracking saved.",
    ),
  );
  expect(mocks.save).toHaveBeenLastCalledWith("event", "summit", "deal", {
    invoiceSentDate: "2024-02-29",
    invoiceReference: " invoice 😀 ",
  });
  view.rerender(
    createElement(SponsorInvoiceEditor, {
      ...props,
      invoiceSentDate: "2024-02-29",
      invoiceReference: "invoice 😀",
    }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Clear invoice tracking" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("status").textContent).toBe(
      "Invoice tracking cleared.",
    ),
  );
  expect(mocks.save).toHaveBeenLastCalledWith("event", "summit", "deal", {
    invoiceSentDate: null,
    invoiceReference: null,
  });
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
});
it("shows the complete safe failure message without losing edits", async () => {
  mocks.save.mockRejectedValue(new Error("private"));
  render(
    createElement(SponsorInvoiceEditor, {
      eventId: "event",
      slug: "summit",
      eventSponsorId: "deal",
      invoiceSentDate: "2026-12-17",
      invoiceReference: "keep me",
    }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Save invoice tracking" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "Unable to save invoice tracking.",
    ),
  );
  expect(
    (
      screen.getByLabelText(
        "Invoice reference (optional, up to 120 characters)",
      ) as HTMLInputElement
    ).value,
  ).toBe("keep me");
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it("renders saved invoice fields in the expanded event sponsorship view", () => {
  type Props = Parameters<typeof SponsorsTab>[0];
  const eventSponsor = {
    id: "deal",
    sponsor: {
      companyName: "Synthetic sponsor",
      contactName: "",
      contactEmail: "",
      contacts: [],
    },
    tier: {
      id: "gold",
      name: "Gold",
      benefits: [],
      benefitItems: [],
      ticketsIncluded: 0,
    },
    invoiceSentDate: new Date("2026-12-17T00:00:00Z"),
    invoiceReference: "Event reference",
    benefitStatuses: [],
    addOns: [],
    booths: [],
    customBenefits: null,
  } as unknown as Props["eventSponsors"][number];
  render(
    createElement(SponsorsTab, {
      eventId: "event",
      slug: "summit",
      tiers: [],
      addOns: [],
      eventSponsors: [eventSponsor],
      compUsageBySponsor: {},
      ticketTypes: [],
      run: vi.fn(),
      isPending: false,
    }),
  );
  fireEvent.click(screen.getByText("Synthetic sponsor"));
  expect(
    (screen.getByLabelText("Invoice sent date") as HTMLInputElement).value,
  ).toBe("2026-12-17");
  expect(
    (
      screen.getByLabelText(
        "Invoice reference (optional, up to 120 characters)",
      ) as HTMLInputElement
    ).value,
  ).toBe("Event reference");
});
