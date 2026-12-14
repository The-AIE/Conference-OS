/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TicketsSection } from "@/app/(public)/events/[eventSlug]/components/landing-sections/tickets";
import type { EventLandingSectionsProps } from "@/app/(public)/events/[eventSlug]/components/landing-sections/_shared";
import { getEventTypeCapabilities } from "@/lib/event-type";
import { resolveEventPageConfig } from "@/lib/event-page-config";
it.each([["DINNER", "RSVP"], ["COHORT", "Enroll"], ["WORKSHOP", "Enroll"]])("retains external %s label and authored body", (eventType, label) => {
  const type = getEventTypeCapabilities(eventType);
  const resolved = resolveEventPageConfig(null, { name: "Example" });
  const html = renderToStaticMarkup(createElement(TicketsSection, { resolved, eventSlug: "example", ticketCtaExternal: true, ticketCtaHref: "https://tickets.example.org/options", registerCtaLabel: eventType === "WORKSHOP" ? label : type.registerCtaLabel, ticketsSectionBody: "Choose the session that suits you." } as EventLandingSectionsProps));
  expect(html).toContain(`>${label}<`);
  expect(html).toContain("Choose the session that suits you.");
  expect(html).not.toContain("Registration open. View ticket options.");
});
