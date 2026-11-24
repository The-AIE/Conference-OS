/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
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

  it("always offers turning sharing off", () => {
    renderControls(true, false);

    expect(screen.getByRole("button", { name: "Turn off badge-scan sharing" })).toBeTruthy();
  });
});
