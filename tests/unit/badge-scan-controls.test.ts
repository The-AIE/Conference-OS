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

import {
  BadgeScanControls,
  statusLine,
} from "../../src/app/(public)/events/[eventSlug]/privacy/badge-scan-controls";

function renderControls(
  sharing: boolean,
  basis: Parameters<typeof statusLine>[1] = "choice"
) {
  render(
    createElement(BadgeScanControls, {
      eventSlug: "example",
      disclosureText: "Disclosure.",
      disclosureVersion: "2026-11-24.1",
      sharing,
      basis,
      choiceAt: null,
    })
  );
}

describe("badge-scan controls on the privacy page", () => {
  it("offers the turn-on button whenever sharing is off: the page only shows a registration under the sign-in's email", () => {
    // The page and its actions match by the signed-in email only, so turning
    // on can't fail for a registration shown here (#329 r4685401770).
    renderControls(false);

    expect(screen.getByRole("button", { name: "Share my details on badge scans" })).toBeTruthy();
  });

  it("says a holder who was never shown the disclosure is off until they turn it on", () => {
    // Owner decision 2026-11-24: no consent rows means off (#329 r4683956811).
    renderControls(false, "not-disclosed");

    expect(screen.getByText("Off until you turn it on")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Share my details on badge scans" })).toBeTruthy();
  });

  it("names the reason for each state", () => {
    expect(statusLine(false, "not-disclosed")).toBe("Off until you turn it on");
    expect(statusLine(true, "sponsor-sharing-granted")).toBe("On (you agreed to share with sponsors)");
    expect(statusLine(false, "sponsor-sharing-declined")).toBe("Off (you declined sponsor sharing)");
    expect(statusLine(true, "choice")).toBe("On");
    expect(statusLine(false, "choice")).toBe("Off");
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
      })
    );

    expect(screen.getByText("Nov 24, 2026, 2:30 AM UTC")).toBeTruthy();
  });

  it("always offers turning sharing off", () => {
    renderControls(true);

    expect(screen.getByRole("button", { name: "Turn off badge-scan sharing" })).toBeTruthy();
  });
});
