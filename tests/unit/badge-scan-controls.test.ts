/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { render, screen } from "../helpers/component-render";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../src/app/(public)/events/[eventSlug]/privacy/actions", () => ({
  setBadgeScanSharingAction: vi.fn(),
}));

import { BadgeScanControls } from "../../src/app/(public)/events/[eventSlug]/privacy/badge-scan-controls";

function renderControls(sharing: boolean, canTurnOn: boolean) {
  render(
    createElement(BadgeScanControls, {
      eventSlug: "example",
      disclosureText: "Disclosure.",
      disclosureVersion: "2026-11-24.1",
      sharing,
      basis: "choice",
      choiceAt: null,
      canTurnOn,
    })
  );
}

describe("badge-scan controls on the privacy page", () => {
  it("offers no turn-on button to a sign-in matched by account only, and says how to turn it on", () => {
    // The turn-on action requires an email match, so a button here would
    // always fail (r4683957607).
    renderControls(false, false);

    expect(screen.queryByRole("button", { name: "Share my details on badge scans" })).toBeNull();
    expect(screen.getByText(/sign in with the email on this registration/)).toBeTruthy();
  });

  it("offers the turn-on button when the sign-in's email matches", () => {
    renderControls(false, true);

    expect(screen.getByRole("button", { name: "Share my details on badge scans" })).toBeTruthy();
  });

  it("shows when the choice last changed in an explicit zone, so server and browser render the same text", () => {
    // CodeRabbit r4684772407: a bare toLocaleString uses each environment's
    // zone, so a UTC server and a Pacific browser could print different dates.
    // The suite pins TZ=UTC, so this case runs in Pacific time: there the
    // fixture is Nov 23 locally, and only an explicit UTC zone prints Nov 24.
    const zone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    onTestFinished(() => {
      process.env.TZ = zone;
    });
    expect(new Date("2026-11-24T02:30:00.000Z").getDate()).toBe(23);
    render(
      createElement(BadgeScanControls, {
        eventSlug: "example",
        disclosureText: "Disclosure.",
        disclosureVersion: "2026-11-24.1",
        sharing: false,
        basis: "choice",
        choiceAt: "2026-11-24T02:30:00.000Z",
        canTurnOn: true,
      })
    );

    expect(screen.getByText("Nov 24, 2026, 2:30 AM UTC")).toBeTruthy();
  });

  it("always offers turning sharing off", () => {
    renderControls(true, false);

    expect(screen.getByRole("button", { name: "Turn off badge-scan sharing" })).toBeTruthy();
  });
});
