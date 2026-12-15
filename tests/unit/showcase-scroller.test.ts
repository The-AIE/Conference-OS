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
import { ShowcaseScroller } from "@/components/showcase-scroller";

const card = (name: string, key?: string) =>
  h("a", { key, href: `/speakers/${name}` }, name);
const scroller = (...children: React.ReactNode[]) =>
  h(ShowcaseScroller, { label: "Featured speakers" }, ...children);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("omits an empty scroller and preserves reachable named links", () => {
  const { container, rerender } = render(scroller(null, false));
  expect(container.innerHTML).toBe("");
  rerender(scroller(card("Cedar", "cedar")));
  expect(
    screen.getByRole("region", { name: "Featured speakers" }).tabIndex,
  ).toBe(0);
  expect(screen.getByRole("link", { name: "Cedar" }).getAttribute("href")).toBe(
    "/speakers/Cedar",
  );
});

it("preserves keyed DOM and focus through reorder and filtering", () => {
  const { rerender } = render(
    scroller(
      card("Cedar", "cedar"),
      card("River", "river"),
      card("Sage", "sage"),
    ),
  );
  const river = screen.getByRole("link", { name: "River" });
  river.scrollIntoView = vi.fn();
  river.focus();
  rerender(
    scroller(
      card("Sage", "sage"),
      card("River", "river"),
      card("Cedar", "cedar"),
    ),
  );
  expect(screen.getByRole("link", { name: "River" })).toBe(river);
  expect(document.activeElement).toBe(river);
  rerender(scroller(card("River", "river"), card("Sage", "sage")));
  expect(screen.getByRole("link", { name: "River" })).toBe(river);
  expect(document.activeElement).toBe(river);
});

it("keeps an unkeyed positional fallback without colliding with nested keys", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const { rerender } = render(scroller(card("First"), card("Second")));
  const first = screen.getByRole("link", { name: "First" });
  rerender(scroller(card("First"), card("Changed")));
  expect(screen.getByRole("link", { name: "First" })).toBe(first);
  rerender(
    scroller([card("Cedar", "0")], [card("River", "0")], card("Unkeyed")),
  );
  expect(screen.getAllByRole("link")).toHaveLength(3);
  expect(error).not.toHaveBeenCalled();
});

it("does not move a pointer-focused non-leading target before click; Tab brings it into view", () => {
  render(scroller(card("Cedar", "cedar"), card("River", "river")));
  const river = screen.getByRole("link", { name: "River" });
  river.scrollIntoView = vi.fn();
  const click = vi.fn((event: MouseEvent) => event.preventDefault());
  river.addEventListener("click", click);
  fireEvent.pointerDown(river);
  river.focus();
  fireEvent.pointerUp(river);
  fireEvent.click(river);
  expect(click).toHaveBeenCalledOnce();
  expect(river.scrollIntoView).not.toHaveBeenCalled();
  expect(river.getAttribute("href")).toBe("/speakers/River");
  river.blur();
  fireEvent.keyDown(document, { key: "Tab" });
  river.focus();
  expect(river.scrollIntoView).toHaveBeenCalledWith({
    block: "nearest",
    inline: "nearest",
    behavior: "instant",
  });
});

it.each(["ltr", "negative", "reverse", "default"])(
  "pages both logical ends in the %s model",
  (model) => {
    const create = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag, options) => {
      const el = create(tag, options);
      el.style.direction = model === "ltr" ? "ltr" : "rtl";
      let left = model === "default" ? 1 : 0;
      Object.defineProperty(el, "scrollLeft", {
        configurable: true,
        get: () => left,
        set: (value) => {
          left = model === "negative" ? Math.min(0, value) : value;
        },
      });
      return el;
    });
    let measure!: FrameRequestCallback;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      measure = callback;
      return 1;
    });
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    render(
      scroller(
        card("Cedar", "cedar"),
        card("River", "river"),
        card("Sage", "sage"),
      ),
    );
    const region = screen.getByRole("region");
    const sign = model === "negative" || model === "default" ? -1 : 1;
    let position = model === "default" ? 800 : 0;
    const scrollBy = vi.fn(({ left }: ScrollToOptions) => {
      position = Math.max(
        model === "negative" ? -800 : 0,
        Math.min(model === "negative" ? 0 : 800, position + left!),
      );
      fireEvent.scroll(region);
    });
    Object.defineProperties(region, {
      clientWidth: { value: 400 },
      scrollWidth: { value: 1200 },
      scrollLeft: { get: () => position },
      scrollBy: { value: scrollBy },
    });
    act(() => measure(0));
    const previous = screen.getByRole("button", {
      name: "Previous Featured speakers",
    }) as HTMLButtonElement;
    const next = screen.getByRole("button", {
      name: "Next Featured speakers",
    }) as HTMLButtonElement;
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    for (let i = 0; i < 3; i++) {
      fireEvent.click(next);
      act(() => measure(0));
    }
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: 340 * sign,
      behavior: "instant",
    });
    expect(next.disabled).toBe(true);
    expect(previous.disabled).toBe(false);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "100",
    );
    for (let i = 0; i < 3; i++) {
      fireEvent.click(previous);
      act(() => measure(0));
    }
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "0",
    );
    fireEvent.keyDown(region, {
      key: model === "ltr" ? "ArrowRight" : "ArrowLeft",
    });
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: 340 * sign,
      behavior: "instant",
    });
    fireEvent.keyDown(region, {
      key: model === "ltr" ? "ArrowLeft" : "ArrowRight",
    });
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: -340 * sign,
      behavior: "instant",
    });
    scrollBy.mockClear();
    fireEvent.keyDown(screen.getAllByRole("link")[0], { key: "ArrowRight" });
    expect(scrollBy).not.toHaveBeenCalled();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    fireEvent.click(next);
    expect(scrollBy).toHaveBeenLastCalledWith({
      left: 340 * sign,
      behavior: "smooth",
    });
  },
);

it("reserves the same control geometry on the server, first hydration and overflow changes", async () => {
  let measure!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    measure = callback;
    return 1;
  });
  const element = scroller(card("Cedar", "cedar"), card("River", "river"));
  const host = document.createElement("div");
  host.innerHTML = renderToString(element);
  document.body.append(host);
  const controls = host.querySelector<HTMLElement>("[data-showcase-controls]")!;
  const classes = controls.className;
  expect(classes).toContain("h-11");
  expect(controls.style.visibility).toBe("hidden");
  const error = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(host, element, { onRecoverableError: error });
  });
  expect(host.querySelector("[data-showcase-controls]")).toBe(controls);
  const region = host.querySelector<HTMLElement>("[role=region]")!;
  let width = 1200;
  Object.defineProperties(region, {
    clientWidth: { value: 400 },
    scrollWidth: { get: () => width },
  });
  act(() => measure(0));
  expect(controls.style.visibility).toBe("visible");
  expect(controls.className).toBe(classes);
  width = 400;
  fireEvent.scroll(region);
  act(() => measure(0));
  expect(controls.style.visibility).toBe("hidden");
  expect(controls.className).toBe(classes);
  expect(error).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  host.remove();
});

it("keeps unmasked paint padding, snap points and 44px controls", () => {
  const { container } = render(
    scroller(card("Cedar", "cedar"), card("River", "river")),
  );
  const region = screen.getByRole("region");
  expect(region.className).toContain("p-6 scroll-p-6");
  expect(region.className).toContain("snap-x snap-mandatory");
  expect(region.className).toContain("focus-visible:-outline-offset-2");
  expect(region.className).not.toContain("mask");
  expect(container.querySelector("li")!.className).toContain("snap-start");
  for (const button of container.querySelectorAll("button"))
    expect(button.className).toContain("h-11 w-11");
});
