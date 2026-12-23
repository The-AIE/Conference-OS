/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../helpers/component-render";
import { buildBadgeScanDisclosureText } from "../../src/lib/sponsor-consent";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: unknown }) =>
    createElement("a", { href, ...props }, children as never),
}));

import { BadgeScanChoice } from "../../src/app/(public)/events/[eventSlug]/register/badge-scan-choice";

/** The disclosure sentence the form shows, without its heading. */
function shownDisclosure(eventName: string): string {
  const { container } = render(
    createElement(BadgeScanChoice, { eventName, eventSlug: "example-conf", optOut: false, onOptOutChange: () => {} })
  );
  const text = container.querySelector("p")?.textContent ?? "";
  return text.replace(/^Badge scans at sponsor booths — /, "").replace(/\s+/g, " ").trim();
}

describe("badge-scan disclosure shown at registration", () => {
  it("is the text stored as evidence with the choice", () => {
    expect(shownDisclosure("Example Conf 2027")).toBe(buildBadgeScanDisclosureText("Example Conf 2027"));
  });

  it("matches the stored text when the event name is blank", () => {
    expect(shownDisclosure("  ")).toBe(buildBadgeScanDisclosureText("  "));
  });
});
