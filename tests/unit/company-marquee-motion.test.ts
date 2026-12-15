/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import { act, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
import {
  CompanyMarquee,
  type MarqueeEntry,
} from "@/components/company-marquee";
const entries = (count: number): MarqueeEntry[] =>
  Array.from({ length: count }, (_, i) => ({
    name: `Workshop ${i}`,
    imageUrl: `/org-marks/workshop-${i}.svg`,
    kind: "company",
  }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([0, 1, 15, 16, 17, 23])(
  "deals %i usable entries deterministically into counter-moving rows",
  (count) => {
    const { container } = render(
      h(CompanyMarquee, { items: entries(count), tile: "compact" }),
    );
    const tracks = [
      ...container.querySelectorAll<HTMLElement>(".public-ticker-track"),
    ];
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
  const { container, rerender } = render(
    h(CompanyMarquee, { items: [...entries(15), ...missing] }),
  );
  expect(container.querySelectorAll(".public-ticker-track")).toHaveLength(1);
  rerender(h(CompanyMarquee, { items: missing }));
  expect(container.innerHTML).toBe("");
});

it("shares explicit pause across rows and hover cannot resume it", () => {
  const { container } = render(h(CompanyMarquee, { items: entries(17) }));
  const strip = container.querySelector("[data-marquee-strip]")!;
  const paused = () =>
    [...container.querySelectorAll<HTMLElement>(".public-ticker-track")].map(
      (track) => track.dataset.paused,
    );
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
  const { container } = render(
    h(CompanyMarquee, { items, tile: "compact", speedSeconds: 300 }),
  );
  const tracks = [
    ...container.querySelectorAll<HTMLElement>(".public-ticker-track"),
  ];
  const geometry = tracks.map((track) => [
    track.style.cssText,
    (track.firstElementChild as HTMLElement).style.cssText,
  ]);
  const secondRow = tracks[1].innerHTML;
  fireEvent.error(container.querySelector('img[alt="Cedar"]')!);
  expect(container.querySelector('img[alt="Cedar"]')).toBeNull();
  expect(tracks[1].innerHTML).toBe(secondRow);
  expect(tracks[0].firstElementChild!.children).toHaveLength(7);
  fireEvent.error(container.querySelector('img[alt="Workshop 0"]')!);
  expect(container.querySelector('img[alt="Workshop 0"]')).toBeNull();
  expect(screen.getAllByText("Workshop 0")).toHaveLength(2);
  expect(
    tracks.map((track) => [
      track.style.cssText,
      (track.firstElementChild as HTMLElement).style.cssText,
    ]),
  ).toEqual(geometry);
  for (const track of tracks) {
    expect(track.children[0].innerHTML).toBe(track.children[1].innerHTML);
    expect(track.style.getPropertyValue("--marquee-duration")).toBe("300s");
  }
  // All failed companies still have accessible text, including safe HTML escaping.
  for (const img of [...container.querySelectorAll("img")])
    fireEvent.error(img);
  expect(screen.getAllByText("Workshop 14")).toHaveLength(2);
  expect(container.querySelectorAll(".public-ticker-track")).toHaveLength(2);
});

it("keeps equal default row durations and one static accessible roster with reduced motion", () => {
  const { container, rerender } = render(
    h(CompanyMarquee, { items: entries(17) }),
  );
  expect(
    [...container.querySelectorAll<HTMLElement>(".public-ticker-track")].map(
      (track) => track.style.getPropertyValue("--marquee-duration"),
    ),
  ).toEqual(["110s", "110s"]);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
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
