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
const scroller = (...children: React.ReactNode[]) => h(ShowcaseScroller, { label: "Featured speakers" }, ...children);
const keyed = (...names: string[]) => scroller(...names.map((name) => card(name, name.toLowerCase())));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("omits an empty scroller and preserves reachable named links", () => {
  const { container, rerender } = render(scroller(null, false));
  expect(container.innerHTML).toBe("");
  rerender(scroller(card("Cedar", "cedar")));
  expect( screen.getByRole("region", { name: "Featured speakers" }).tabIndex, ).toBe(0);
  expect(screen.getByRole("link", { name: "Cedar" }).getAttribute("href")).toBe( "/speakers/Cedar", );
});

it("preserves keyed DOM and focus through reorder and filtering", () => {
  const { rerender } = render(keyed("Cedar", "River", "Sage"));
  const river = screen.getByRole("link", { name: "River" });
  river.scrollIntoView = vi.fn();
  river.focus();
  rerender(keyed("Sage", "River", "Cedar"));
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
  rerender( scroller([card("Cedar", "0")], [card("River", "0")], card("Unkeyed")), );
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
  expect(river.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest", behavior: "instant", });
});

it("suppresses touch compatibility focus after pointerup until click, then reveals keyboard focus", () => {
  render(keyed("Cedar", "River"));
  const river = screen.getByRole("link", { name: "River" });
  river.scrollIntoView = vi.fn();
  fireEvent.pointerDown(river, { pointerType: "touch" });
  fireEvent.pointerUp(river, { pointerType: "touch" });
  river.focus();
  fireEvent.click(river);
  expect(river.scrollIntoView).not.toHaveBeenCalled();
  river.blur(); fireEvent.keyDown(river, { key: "Tab" }); river.focus();
  expect(river.scrollIntoView).toHaveBeenCalledOnce();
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
          const sized = el.style.height && (el.firstElementChild as HTMLElement)?.style.height;
          left = !sized && el.dir === "rtl" ? 0 : model === "negative" ? Math.min(0, value) : value;
        },
      });
      return el;
    });
    let measure!: FrameRequestCallback;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { measure = callback; return 1; });
    let motionChanged!: () => void;
    const query = { matches: true, addEventListener: vi.fn((_, fn) => { motionChanged = fn; }), removeEventListener: vi.fn() };
    vi.stubGlobal("matchMedia", () => query);
    render(keyed("Cedar", "River", "Sage"));
    const region = screen.getByRole("region");
    const sign = model === "negative" || model === "default" ? -1 : 1;
    let position = model === "default" ? 800 : 0;
    const scrollBy = vi.fn(({ left }: ScrollToOptions) => { position = Math.max( model === "negative" ? -800 : 0, Math.min(model === "negative" ? 0 : 800, position + left!), ); fireEvent.scroll(region); });
    Object.defineProperties(region, { clientWidth: { value: 400 }, scrollWidth: { value: 1200 }, scrollLeft: { get: () => position }, scrollBy: { value: scrollBy }, });
    act(() => measure(0));
    const previous = screen.getByRole("button", { name: "Previous Featured speakers", }) as HTMLButtonElement;
    const next = screen.getByRole("button", { name: "Next Featured speakers", }) as HTMLButtonElement;
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    expect(next.getAttribute("aria-disabled")).toBe("false");
    for (const [active, other, direction, progress] of [[next, previous, 1, "72%"], [previous, next, -1, "0%"]] as const) {
      active.focus();
      for (let i = 0; i < 3; i++) {
        fireEvent.click(active);
        act(() => measure(0));
      }
      expect(scrollBy).toHaveBeenLastCalledWith({ left: 340 * sign * direction, behavior: "instant" });
      expect(active.getAttribute("aria-disabled")).toBe("true");
      expect(other.getAttribute("aria-disabled")).toBe("false");
      expect(document.activeElement).toBe(active);
      expect(active.disabled).toBe(false);
      const indicator = region.parentElement!.querySelector<HTMLElement>('[data-scroll-position]')!;
      expect(indicator.getAttribute('aria-hidden')).toBe('true');
      expect((indicator.firstElementChild as HTMLElement).style.insetInlineStart).toBe(progress);
      expect(screen.queryByRole("progressbar")).toBeNull();
      const calls = scrollBy.mock.calls.length;
      fireEvent.click(active);
      expect(scrollBy).toHaveBeenCalledTimes(calls);
    }
    fireEvent.keyDown(region, { key: model === "ltr" ? "ArrowRight" : "ArrowLeft", });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 340 * sign, behavior: "instant", });
    fireEvent.keyDown(region, { key: model === "ltr" ? "ArrowLeft" : "ArrowRight", });
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -340 * sign, behavior: "instant", });
    scrollBy.mockClear();
    fireEvent.keyDown(screen.getAllByRole("link")[0], { key: "ArrowRight" });
    expect(scrollBy).not.toHaveBeenCalled();
    act(() => { query.matches = false; motionChanged(); });
    fireEvent.click(next);
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 340 * sign, behavior: "smooth", });
  },
);

it("reserves the same control geometry on the server, first hydration and overflow changes", async () => {
  let measure!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { measure = callback; return 1; });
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
  await act(async () => { root = hydrateRoot(host, element, { onRecoverableError: error }); });
  expect(host.querySelector("[data-showcase-controls]")).toBe(controls);
  const region = host.querySelector<HTMLElement>("[role=region]")!;
  let width = 1200;
  Object.defineProperties(region, { clientWidth: { value: 400 }, scrollWidth: { get: () => width }, });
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
  const { container } = render( scroller(card("Cedar", "cedar"), card("River", "river")), );
  const region = screen.getByRole("region");
  expect(region.className).toContain("p-6 scroll-p-6");
  expect(region.className).toContain("snap-x snap-mandatory");
  expect(region.className).toContain("focus-visible:-outline-offset-2");
  expect(region.className).not.toContain("mask");
  expect(container.querySelector("li")!.className).toContain("snap-start");
  for (const button of container.querySelectorAll("button"))
    expect(button.className).toContain("h-11 w-11");
});

it("uses one resize observer per scroller and no document keyboard or redundant resize listener", () => {
  const observe = vi.fn(), disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe = observe; disconnect = disconnect; });
  const documentListener = vi.spyOn(document, "addEventListener");
  const windowListener = vi.spyOn(window, "addEventListener");
  const { unmount } = render(h("div", null, scroller(card("Cedar")), scroller(card("River"))));
  expect(observe).toHaveBeenCalledTimes(4);
  expect(documentListener.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(0);
  expect(windowListener.mock.calls.filter(([type]) => type === "resize")).toHaveLength(0);
  unmount();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
