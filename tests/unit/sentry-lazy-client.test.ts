/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EARLY_ERROR_LIMIT,
  deferredSentryReady,
  startDeferredSentry,
  type DeferredSentry,
} from "@/lib/sentry/lazy-client";

function fakeSdk() {
  const sdk = {
    init: vi.fn<(options: unknown) => unknown>(),
    captureException: vi.fn<(exception: unknown) => unknown>(),
    captureRouterTransitionStart: vi.fn<(href: string, navigationType: string) => void>(),
  };
  return sdk satisfies DeferredSentry;
}

/** Holds the scheduled callback so a test decides when "idle" arrives. */
function manualSchedule() {
  let run: (() => void) | null = null;
  return {
    schedule: (cb: () => void) => {
      run = cb;
    },
    fire: () => run?.(),
  };
}

/**
 * Dispatch a synthetic window error. It is cancelled after dispatch so the
 * test runner does not count it as an unhandled error of its own.
 */
function raise(error: unknown) {
  const event = new ErrorEvent("error", { error, message: String(error), cancelable: true });
  const swallow = (e: Event) => {
    if (e === event) e.preventDefault();
  };
  window.addEventListener("error", swallow);
  window.dispatchEvent(event);
  window.removeEventListener("error", swallow);
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = "https://public@o0.ingest.sentry.io/0";
});

afterEach(() => {
  delete process.env.NEXT_PUBLIC_SENTRY_DSN;
});

describe("deferred browser Sentry (#2299)", () => {
  it("does not import the SDK until the browser is idle", async () => {
    const sdk = fakeSdk();
    const load = vi.fn(async () => sdk);
    const idle = manualSchedule();
    const client = startDeferredSentry(load, idle.schedule, true);

    expect(load).not.toHaveBeenCalled();
    idle.fire();
    await expect(client.ready).resolves.toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  it("forwards errors raised before init, then stops buffering", async () => {
    const sdk = fakeSdk();
    const idle = manualSchedule();
    const client = startDeferredSentry(async () => sdk, idle.schedule, true);
    const early = new Error("early");
    raise(early);

    idle.fire();
    await client.ready;
    expect(sdk.captureException).toHaveBeenCalledWith(early);

    raise(new Error("after init"));
    // After init Sentry's own handlers own window errors; the buffer is gone.
    expect(sdk.captureException).toHaveBeenCalledTimes(1);
  });

  it("caps the early-error buffer", async () => {
    const sdk = fakeSdk();
    const idle = manualSchedule();
    const client = startDeferredSentry(async () => sdk, idle.schedule, true);
    for (let i = 0; i < EARLY_ERROR_LIMIT + 5; i++) raise(new Error(`e${i}`));

    idle.fire();
    await client.ready;
    expect(sdk.captureException).toHaveBeenCalledTimes(EARLY_ERROR_LIMIT);
  });

  it("routes navigations to the SDK only once it is live", async () => {
    const sdk = fakeSdk();
    const idle = manualSchedule();
    const client = startDeferredSentry(async () => sdk, idle.schedule, true);

    client.onRouterTransitionStart("/a", "push");
    expect(sdk.captureRouterTransitionStart).not.toHaveBeenCalled();

    idle.fire();
    await client.ready;
    client.onRouterTransitionStart("/b", "push");
    expect(sdk.captureRouterTransitionStart).toHaveBeenCalledWith("/b", "push");
  });

  it("never loads anything without a DSN", async () => {
    const load = vi.fn();
    const client = startDeferredSentry(load, (run) => run(), false);
    await expect(client.ready).resolves.toBe(false);
    expect(load).not.toHaveBeenCalled();
    client.onRouterTransitionStart("/x", "push");
  });

  it("resolves false and keeps the page running when the SDK fails to load", async () => {
    const idle = manualSchedule();
    const client = startDeferredSentry(
      () => Promise.reject(new Error("chunk failed")),
      idle.schedule,
      true,
    );
    raise(new Error("buffered"));
    idle.fire();
    await expect(client.ready).resolves.toBe(false);
    expect(deferredSentryReady()).toBe(client.ready);
  });
});

describe("captureException waits for the deferred client (#2299)", () => {
  it("captures after init instead of against an uninitialized SDK", async () => {
    const order: string[] = [];
    const sdk = fakeSdk();
    vi.doMock("@sentry/nextjs", () => ({
      captureException: (e: unknown) => order.push(`capture:${(e as Error).message}`),
      withScope: vi.fn(),
    }));
    const idle = manualSchedule();
    const client = startDeferredSentry(
      async () => {
        order.push("init");
        return sdk;
      },
      idle.schedule,
      true,
    );
    const { captureException } = await import("@/lib/sentry/capture");

    const pending = captureException(new Error("boom"));
    await Promise.resolve();
    expect(order).toEqual([]);

    idle.fire();
    await client.ready;
    await pending;
    expect(order).toEqual(["init", "capture:boom"]);
    vi.doUnmock("@sentry/nextjs");
  });
});
