/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement as h } from "react";
import { expect, it } from "vitest";
import { render, screen } from "../helpers/component-render";
import { SpeakersSection } from "@/app/(public)/events/[eventSlug]/components/landing-sections/speakers";
import type { EventLandingSectionsProps } from "@/app/(public)/events/[eventSlug]/components/landing-sections/_shared";

it.each(["orbit", "broadside"] as const)(
  "keeps %s speaker links and a valid accessible container",
  (visualTemplate) => {
    const props = {
      visualTemplate,
      eventSlug: "workshop",
      featuredSpeakers: [
        {
          name: "Cedar Vale",
          photo: null,
          title: "Builder",
          company: "Workshop",
        },
      ],
    } as EventLandingSectionsProps;
    const { container } = render(h(SpeakersSection, props));
    expect(
      screen.getByRole("link", { name: /^Cedar Vale/ }).getAttribute("href"),
    ).toBe("/events/workshop/speakers/cedar-vale");
    expect(
      screen
        .getByRole("link", { name: "See all speakers →" })
        .getAttribute("href"),
    ).toBe("/events/workshop/speakers");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    if (visualTemplate === "broadside") {
      expect(
        screen.getByRole("list", { name: "Featured speakers" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("region", { name: "Featured speaker cards" }),
      ).toBeNull();
      expect(container.querySelector("article")).toBeTruthy();
    } else {
      expect(
        screen.getByRole("region", { name: "Featured speaker cards" }),
      ).toBeTruthy();
    }
    expect(container.querySelector("[label]")).toBeNull();
  },
);
