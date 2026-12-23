/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
import { ShowcaseScroller } from "@/components/showcase-scroller";
import { CompanyMarquee } from "@/components/company-marquee";
afterEach(() => vi.unstubAllGlobals());
it("documents the delivered showcase interactions literally", () => {
  const guide = readFileSync("docs/user/event-setup-how-to.md", "utf8");
  const contract = Object.fromEntries(guide.split("\n").filter((line) => line.startsWith("|")).map((line) => line.split("|").slice(1, 3).map((cell) => cell.trim())));
  const query = { matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("matchMedia", () => query);
  const items = Array.from({ length: Number(contract["Two-row minimum usable entries"]) }, (_, i) => ({ name: `Company ${i}`, imageUrl: null, kind: "company" as const }));
  const { container, rerender } = render(h(CompanyMarquee, { items: items.slice(1) }));
  expect(container.querySelectorAll(".public-ticker-track")).toHaveLength(1);
  rerender(h(CompanyMarquee, { items })); expect(container.querySelectorAll(".public-ticker-track")).toHaveLength(2);
  query.matches = true; rerender(h(CompanyMarquee, { items }));
  expect(contract["Reduced-motion marquee"]).toBe(container.querySelector(".public-ticker-track") ? "animated" : "static");
  expect(screen.queryByRole("button")).toBeNull(); expect(screen.getAllByText(/^Company /)).toHaveLength(items.length);
  rerender(h(ShowcaseScroller, { label: "Contract" }, h("a", { href: "#card" }, "Card")));
  const region = screen.getByRole("region"), scrollBy = vi.fn();
  Object.defineProperties(region, { clientWidth: { value: 400 }, scrollWidth: { value: 1200 }, scrollBy: { value: scrollBy } });
  fireEvent.keyDown(region, { key: "ArrowRight" });
  expect(scrollBy).toHaveBeenCalledWith({ left: 340, behavior: contract["Reduced-motion paging"] });
});
