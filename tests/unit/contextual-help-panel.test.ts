/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pathname: "/organizer/events/demo/schedule",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));

import { ContextualHelpPanel } from "../../src/components/contextual-help-panel";

async function flushEffects() {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
}

describe("ContextualHelpPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.pathname = "/organizer/events/demo/schedule";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("loads route-scoped help and restores trigger focus after Escape", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        help: {
          content: "## Build the schedule\n\nUse the schedule workspace.",
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await act(async () => {
      root.render(createElement(ContextualHelpPanel));
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open schedule help"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("Help");
    trigger?.focus();
    act(() => trigger?.click());
    await flushEffects();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.classList.contains("dark")).toBe(true);
    expect(dialog?.classList.contains("motion-reduce:animate-none")).toBe(true);
    expect(
      document.body
        .querySelector("[data-contextual-help-overlay]")
        ?.classList.contains("motion-reduce:animate-none"),
    ).toBe(true);
    expect(dialog?.textContent).toContain("Use the schedule workspace.");
    const scrollRegion = dialog?.querySelector<HTMLElement>(
      '[aria-label="Schedule help content"]',
    );
    expect(scrollRegion?.tabIndex).toBe(0);
    expect(scrollRegion?.getAttribute("role")).toBe("region");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/docs?feature=event-schedule",
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );
    expect(
      dialog?.querySelector(
        'a[href="/help/program-operations#build-the-schedule"]',
      ),
    ).not.toBeNull();

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await flushEffects();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("uses a legible trigger treatment on light public headers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));

    await act(async () => {
      root.render(createElement(ContextualHelpPanel, { headerTone: "light" }));
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open schedule help"]',
    );
    expect(trigger?.classList.contains("text-stone-700")).toBe(true);
    expect(trigger?.classList.contains("hover:text-stone-950")).toBe(true);
    expect(trigger?.classList.contains("text-gray-300")).toBe(false);
  });

  it("supports an icon-only trigger without changing its accessible name", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    await act(async () => {
      root.render(createElement(ContextualHelpPanel, { headerTone: "light", iconOnly: true }));
    });
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Open schedule help"]');
    expect(trigger?.textContent).not.toContain("Help");
    expect(trigger?.getAttribute("title")).toBe("Schedule help");
    act(() => trigger?.click());
    await flushEffects();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("announces loading failures without exposing an empty dialog", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));

    await act(async () => {
      root.render(createElement(ContextualHelpPanel));
    });
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Open schedule help"]',
        )
        ?.click(),
    );
    await flushEffects();

    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("Help content is unavailable.");
  });

  it("announces loading in a dedicated status without making the document live", async () => {
    let resolveFetch:
      | ((response: {
          ok: boolean;
          json: () => Promise<{ help: { content: string } }>;
        }) => void)
      | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    await act(async () => {
      root.render(createElement(ContextualHelpPanel));
    });
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Open schedule help"]',
        )
        ?.click(),
    );
    await flushEffects();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector('[role="status"]')?.textContent).toBe(
      "Loading help…",
    );
    expect(dialog?.querySelector("[aria-live]")).toBeNull();
    expect(dialog?.querySelector('[aria-busy="true"]')).not.toBeNull();

    await act(async () => {
      resolveFetch?.({
        ok: true,
        json: async () => ({
          help: { content: "## Loaded section\n\nReady." },
        }),
      });
    });
    await flushEffects();

    expect(dialog?.querySelector('[role="status"]')).toBeNull();
    expect(dialog?.querySelector('[aria-busy="false"]')).not.toBeNull();
    expect(dialog?.textContent).toContain("Ready.");
  });

  it("closes and changes context when the route changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ help: { content: "## Section\n\nHelp." } }),
      }),
    );

    await act(async () => {
      root.render(createElement(ContextualHelpPanel));
    });
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Open schedule help"]',
        )
        ?.click(),
    );
    await flushEffects();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

    mocks.pathname = "/events/demo/register";
    await act(async () => {
      root.render(createElement(ContextualHelpPanel));
    });
    await flushEffects();

    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(
      container.querySelector('button[aria-label="Open registration help"]'),
    ).not.toBeNull();

    mocks.pathname = "/organizer/events/demo/schedule";
    await act(async () => {
      root.render(createElement(ContextualHelpPanel));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });
});
