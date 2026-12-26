/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";

const setAccess = vi.hoisted(() => vi.fn());
vi.mock("@/app/(admin)/organizer/events/[slug]/sponsorship/booth-access-action", () => ({
  setBoothPurchaseAccessAction: setAccess,
}));
vi.mock("@/app/(admin)/organizer/events/[slug]/sponsorship/actions", () => ({}));
vi.mock("@/app/(admin)/organizer/events/[slug]/sponsorship/invite-actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { SponsorsTab } from "@/app/(admin)/organizer/events/[slug]/sponsorship/components/sponsors-tab";

it("shows the existing grant and toggles each purchase independently", () => {
  type Props = Parameters<typeof SponsorsTab>[0];
  const eventSponsor = {
    id: "deal",
    sponsor: { companyName: "Synthetic sponsor", contactName: "", contactEmail: "", contacts: [] },
    tier: { id: "gold", name: "Gold", benefits: [], benefitItems: [], ticketsIncluded: 0 },
    benefitStatuses: [], booths: [],
    addOns: ["Exhibit", "Networking"].map(name => ({
      id: "purchase-" + name, addOnId: "item-" + name, addOn: { name, price: 0 },
    })),
    customBenefits: { boothPurchaseIds: ["purchase-Exhibit"] },
  } as unknown as Props["eventSponsors"][number];
  render(createElement(SponsorsTab, {
    eventId: "event", slug: "summit", tiers: [], addOns: [], eventSponsors: [eventSponsor],
    compUsageBySponsor: {}, ticketTypes: [], run: fn => { void fn(); }, isPending: false,
  }));
  fireEvent.click(screen.getByText("Synthetic sponsor"));
  fireEvent.click(screen.getByRole("checkbox", { name: "Booth access for Exhibit", checked: true }));
  expect(setAccess).toHaveBeenLastCalledWith("summit", "deal", "purchase-Exhibit", false);
  fireEvent.click(screen.getByRole("checkbox", { name: "Booth access for Networking", checked: false }));
  expect(setAccess).toHaveBeenLastCalledWith("summit", "deal", "purchase-Networking", true);
});
