/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement as h, Children, isValidElement, type ReactNode, type ComponentProps } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { act, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
import { CompanyMarquee, type MarqueeEntry } from "@/components/company-marquee";
import { ShowcaseScroller } from "@/components/showcase-scroller";

import { RENDERERS, type HomeRenderContext } from "@/components/homepage-renderers";
import { renderFeaturedEventHero } from "@/components/homepage/featured-event-hero";
import { AttendeeOrganizationsMarquee } from "@/app/(public)/events/[eventSlug]/components/landing-sections/_shared";

const entries = (count: number): MarqueeEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    name: `Workshop ${i}`,
    imageUrl: `/org-marks/workshop-${i}.svg`,
    kind: "company",
  }));
const mountMarquee = (items: MarqueeEntry[], props: Partial<ComponentProps<typeof CompanyMarquee>> = {}) =>
  render(h(CompanyMarquee, { items, ...props }));
const tracksIn = (element: Element) => [...element.querySelectorAll<HTMLElement>(".public-ticker-track")];
const geometryOf = (tracks: HTMLElement[]) => tracks.map((track) => [
  track.style.cssText, (track.firstElementChild as HTMLElement).style.cssText,
]);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([0, 1, 15, 16, 17, 23])(
  "deals %i usable entries deterministically into counter-moving rows",
  (count) => {
    const { container } = mountMarquee(entries(count), { tile: "compact" });
    const tracks = tracksIn(container);
    expect(tracks).toHaveLength(count === 0 ? 0 : count < 16 ? 1 : 2);
    for (const [index, track] of tracks.entries()) {
      expect(track.dataset.direction).toBe(index === 0 ? undefined : "reverse");
      expect(track.children).toHaveLength(2);
      const [original, duplicate] = [...track.children] as HTMLElement[];
      expect(original.getAttribute("aria-hidden")).toBeNull();
      expect(duplicate.getAttribute("aria-hidden")).toBe("true");
      expect(original.innerHTML).toBe(duplicate.innerHTML);
      expect(original.className).toContain("min-w-[100vw]");
      expect(original.style.cssText).toBe(duplicate.style.cssText);
      expect(
        [...original.querySelectorAll("img")].map((img) => img.alt),
      ).toEqual(
        entries(count)
          .filter((_, i) => i % tracks.length === index)
          .map((entry) => entry.name),
      );
    }
    expect(screen.queryAllByRole("img")).toHaveLength(count);
  },
);

it("counts usable entries before splitting and omits portrait-only empty rosters", () => {
  const missing: MarqueeEntry[] = Array.from({ length: 16 }, () => ({
    name: "Missing",
    kind: "person",
    imageUrl: null,
  }));
  const { container, rerender } = mountMarquee([...entries(15), ...missing]);
  expect(container.querySelectorAll(".public-ticker-track")).toHaveLength(1);
  rerender(h(CompanyMarquee, { items: missing }));
  expect(container.innerHTML).toBe("");
});

it("shares explicit pause across rows and hover cannot resume it", () => {
  const { container } = mountMarquee(entries(17));
  const strip = container.querySelector("[data-marquee-strip]")!;
  const paused = () => tracksIn(container).map((track) => track.dataset.paused);
  expect(paused()).toEqual([undefined, undefined]);
  fireEvent.mouseEnter(strip);
  expect(paused()).toEqual(["true", "true"]);
  const pause = screen.getByRole("button", { name: "Pause scrolling" });
  expect(pause.className).toContain("h-11 w-11");
  fireEvent.click(pause);
  fireEvent.mouseLeave(strip);
  expect(paused()).toEqual(["true", "true"]);
  expect(
    screen
      .getByRole("button", { name: "Resume scrolling" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Resume scrolling" }));
  expect(paused()).toEqual([undefined, undefined]);
});

it("keeps failed company fallbacks and removes failed people in every copy without repartitioning", () => {
  const items: MarqueeEntry[] = [
    { name: "Cedar", kind: "person", imageUrl: "/cedar.png" },
    ...entries(15),
  ];
  const { container } = mountMarquee(items, { tile: "compact", speedSeconds: 300 });
  const tracks = tracksIn(container);
  const geometry = geometryOf(tracks);
  const secondRow = tracks[1].innerHTML;
  fireEvent.error(container.querySelector('img[alt="Cedar"]')!);
  expect(container.querySelector('img[alt="Cedar"]')).toBeNull();
  expect(tracks[1].innerHTML).toBe(secondRow);
  expect(tracks[0].firstElementChild!.children).toHaveLength(7);
  fireEvent.error(container.querySelector('img[alt="Workshop 0"]')!);
  expect(container.querySelector('img[alt="Workshop 0"]')).toBeNull();
  expect(screen.getAllByText("Workshop 0")).toHaveLength(2);
  expect(geometryOf(tracks)).toEqual(geometry);
  for (const track of tracks) {
    expect(track.children[0].innerHTML).toBe(track.children[1].innerHTML);
    expect(track.parentElement!.style.getPropertyValue("--marquee-duration")).toBe("300s");
  }
  // All failed companies still have accessible text, including safe HTML escaping.
  for (const img of [...container.querySelectorAll("img")])
    fireEvent.error(img);
  expect(screen.getAllByText("Workshop 14")).toHaveLength(2);
  expect(container.querySelectorAll(".public-ticker-track")).toHaveLength(2);
});

it("keeps equal default row durations and one static accessible roster with reduced motion", () => {
  let changed!: () => void;
  const query = { matches: false, addEventListener: vi.fn((_, fn) => { changed = fn; }), removeEventListener: vi.fn() };
  vi.stubGlobal("matchMedia", () => query);
  const { container, rerender } = mountMarquee(entries(17));
  const durations = tracksIn(container).map((track) => track.parentElement!.style.getPropertyValue("--marquee-duration"));
  expect(durations).toEqual(["220s", "220s"]);
  act(() => { query.matches = true; changed(); });
  rerender(h(CompanyMarquee, { items: entries(17) }));
  expect(container.querySelector(".public-ticker-track")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getAllByRole("img")).toHaveLength(17);
  expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  fireEvent.error(screen.getAllByRole("img")[0]);
  expect(screen.getByText("Workshop 0")).toBeTruthy();
});

it("hydrates the same row structure without a resize subscription or recoverable error", async () => {
  const element = h(CompanyMarquee, { items: entries(17) });
  const host = document.createElement("div");
  host.innerHTML = renderToString(element);
  document.body.append(host);
  const markup = host.innerHTML;
  const error = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(host, element, { onRecoverableError: error });
  });
  expect(host.innerHTML).toBe(markup);
  fireEvent.resize(window);
  expect(host.innerHTML).toBe(markup);
  expect(error).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  host.remove();
});

it("recovers images that failed before hydration attached error listeners", async () => {
  const element = h(CompanyMarquee, {
    items: [
      { name: "Cedar", kind: "person", imageUrl: "/cedar.png" },
      ...entries(15),
    ],
  });
  const host = document.createElement("div");
  host.innerHTML = renderToString(element);
  document.body.append(host);
  for (const img of host.querySelectorAll("img")) {
    Object.defineProperties(img, {
      complete: { value: true },
      naturalWidth: { value: 0 },
    });
  }
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(host, element);
  });
  expect(host.querySelectorAll("img")).toHaveLength(0);
  expect(host.textContent).toContain("Workshop 0");
  expect(host.textContent).not.toContain("Cedar");
  await act(async () => root.unmount());
  host.remove();
});

it("shares one SSR-safe motion subscription across both consumers and cleans up", () => {
  let changed!: () => void;
  const query = { matches: false, addEventListener: vi.fn((_, fn) => { changed = fn; }), removeEventListener: vi.fn() };
  const match = vi.fn(() => query);
  vi.stubGlobal("matchMedia", match);
  const fixture = h("div", null, h(CompanyMarquee, { items: entries(2) }), h(CompanyMarquee, { items: entries(3) }), h(ShowcaseScroller, { label: "Motion" }, h("a", { href: "#card" }, "Card")));
  expect(renderToString(fixture)).toContain("public-ticker-track");
  expect(match).not.toHaveBeenCalled();
  const { container, unmount } = render(fixture);
  expect(query.addEventListener).toHaveBeenCalledTimes(1);
  act(() => { query.matches = true; changed(); });
  expect(container.querySelector(".public-ticker-track")).toBeNull();
  act(() => { query.matches = false; changed(); });
  expect(container.querySelector(".public-ticker-track")).not.toBeNull();
  unmount();
  expect(query.removeEventListener).toHaveBeenCalledTimes(1);
  expect(query.removeEventListener).toHaveBeenCalledWith("change", changed);
});

it("bounds forty independent image failures and does no roster work on hover", () => {
  const name = vi.fn((index: number) => `Workshop ${index}`);
  const kind = vi.fn(() => "company" as const);
  const items = entries(40).map((entry, index) => ({ ...entry, get name() { return name(index); }, get kind() { return kind(); } }));
  const { container } = mountMarquee(items, { tile: "compact" });
  const strip = container.querySelector("[data-marquee-strip]")!;
  name.mockClear(); kind.mockClear();
  for (let index = 0; index < 40; index++) {
    fireEvent.error(container.querySelector(`img[alt="Workshop ${index}"]`)!);
    expect(container.querySelectorAll(`img[alt="Workshop ${index}"]`)).toHaveLength(0);
    expect(screen.getAllByText(`Workshop ${index}`, { exact: true })).toHaveLength(2);
  }
  expect(name.mock.calls.length).toBeLessThanOrEqual(80);
  expect(kind.mock.calls.length).toBeLessThanOrEqual(80);
  name.mockClear(); kind.mockClear();
  for (let index = 0; index < 10; index++) { fireEvent.mouseEnter(strip); fireEvent.mouseLeave(strip); }
  expect(name).not.toHaveBeenCalled();
  expect(kind).not.toHaveBeenCalled();
});

it("retains the shared fade in homepage, featured hero and event landing callers", () => {
  const items = entries(16);
  const ctx = { marqueeItems: items, attendeeOrganizations: items, onFeaturedEventPage: true,
    featured: { name: "Workshop", slug: "workshop", startDate: new Date("2027-04-18"), endDate: new Date("2027-04-19") },
  } as HomeRenderContext;
  function marquee(node: ReactNode): ReactNode {
    for (const child of Children.toArray(node)) if (isValidElement<{ children?: ReactNode }>(child)) {
      if (child.type === CompanyMarquee) return child;
      const nested = marquee(child.props.children);
      if (nested) return nested;
    }
    return null;
  }
  for (const caller of [RENDERERS.SPONSOR_MARQUEE(ctx, {}), renderFeaturedEventHero(ctx, {}), AttendeeOrganizationsMarquee({ items, eventName: "Workshop" })]) {
    const strip = marquee(caller);
    expect(strip).not.toBeNull();
    const { container, unmount } = render(strip);
    expect(container.querySelector<HTMLElement>("[data-marquee-strip]")!.style.maskImage).toContain("linear-gradient");
    expect(container.querySelector("[data-marquee-controls] [aria-controls]")).not.toBeNull();
    unmount();
  }
});
