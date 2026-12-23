/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";

type Result = { success: boolean; badgeScansFollowSponsorSharing?: boolean };
const actions = vi.hoisted(() => ({
  withdrawSponsorDataSharingAction: vi.fn(async (): Promise<Result> => ({ success: true })),
  grantSponsorDataSharingAction: vi.fn(async (): Promise<Result> => ({ success: true })),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../src/app/(public)/events/[eventSlug]/privacy/actions", () => actions);

import { PrivacyControls } from "../../src/app/(public)/events/[eventSlug]/privacy/privacy-controls";

/**
 * The badge-scan state comes back from the action, read with the write, not
 * from the page's props (CodeRabbit r4685772576).
 */
function renderControls(status: "granted" | "withdrawn", follows: boolean | undefined) {
  const result = { success: true, badgeScansFollowSponsorSharing: follows };
  actions.withdrawSponsorDataSharingAction.mockResolvedValue(result);
  actions.grantSponsorDataSharingAction.mockResolvedValue(result);
  render(
    createElement(PrivacyControls, {
      eventSlug: "example",
      eventName: "Example",
      consentText: "Consent text.",
      consentVersion: "v1",
      status,
      grantedAt: null,
      withdrawnAt: null,
    })
  );
}

describe("sponsor-sharing controls on the privacy page", () => {
  it("says a withdrawal turns badge scans off too when there is no badge-scan choice", async () => {
    // r4685403416: the old message said scans "follow the setting above",
    // but with no badge-scan choice the withdrawal itself turns them off.
    renderControls("granted", true);

    fireEvent.click(screen.getByRole("button", { name: "Withdraw consent" }));

    await waitFor(() => expect(screen.getByText(/badge scans now save nothing about you either/)).toBeTruthy());
  });

  it("says badge scans keep the attendee's own choice when there is one", async () => {
    renderControls("granted", false);

    fireEvent.click(screen.getByRole("button", { name: "Withdraw consent" }));

    await waitFor(() => expect(screen.getByText(/Badge scans keep your badge-scan choice/)).toBeTruthy());
    expect(screen.queryByText(/save nothing about you either/)).toBeNull();
  });

  it("points to the Badge scans control when the server couldn't read the badge-scan state", async () => {
    renderControls("granted", undefined);

    fireEvent.click(screen.getByRole("button", { name: "Withdraw consent" }));

    await waitFor(() => expect(screen.getByText(/Check Badge scans for what a badge scan shares/)).toBeTruthy());
    expect(screen.queryByText(/save nothing about you either/)).toBeNull();
    expect(screen.queryByText(/keep your badge-scan choice/)).toBeNull();
  });

  it("says a grant turns badge scans on too when there is no badge-scan choice", async () => {
    renderControls("withdrawn", true);

    fireEvent.click(screen.getByRole("button", { name: /consent|share/i }));

    await waitFor(() => expect(screen.getByText(/badge scans share them too/)).toBeTruthy());
  });
});
