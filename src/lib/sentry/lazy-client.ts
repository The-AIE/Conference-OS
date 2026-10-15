/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Deferred browser Sentry (#2299).
 *
 * Turbopack does not tree-shake @sentry/nextjs, so a static import ships the
 * whole SDK (replay, feedback, rrweb: ~133 KB gzipped) on the critical path
 * of every page even though only error capture is enabled. Instead the SDK
 * is imported once the browser is idle. Errors raised before it arrives are
 * buffered (capped) and forwarded after init, so early failures still reach
 * Sentry.
 */

import { initSentry, isSentryConfigured, type SentryLike } from "./init";

/** The slice of @sentry/nextjs the deferred client uses. */
export type DeferredSentry = SentryLike & {
  captureException: (exception: unknown) => unknown;
  captureRouterTransitionStart: (href: string, navigationType: string) => void;
};

type Loader = () => Promise<DeferredSentry>;

type Schedule = (run: () => void) => void;

/** Errors kept while the SDK loads; the rest are dropped, not queued forever. */
export const EARLY_ERROR_LIMIT = 20;

function scheduleWhenIdle(run: () => void): void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  const start = () =>
    w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 4000 }) : setTimeout(run, 1500);
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

let currentReady: Promise<boolean> | null = null;

/**
 * The running deferred client's readiness, or null when none was started
 * (server, tests). capture.ts awaits it so a browser capture made before the
 * SDK finished loading is sent after init instead of dropped.
 */
export function deferredSentryReady(): Promise<boolean> | null {
  return currentReady;
}

export type DeferredSentryClient = {
  /** Resolves true once the SDK is initialized, false when unconfigured or it failed to load. */
  ready: Promise<boolean>;
  onRouterTransitionStart: (href: string, navigationType: string) => void;
};

export function startDeferredSentry(
  load: Loader,
  schedule: Schedule = scheduleWhenIdle,
  configured: boolean = isSentryConfigured(),
): DeferredSentryClient {
  if (!configured) {
    return { ready: Promise.resolve(false), onRouterTransitionStart: () => {} };
  }

  let sentry: DeferredSentry | null = null;
  const early: unknown[] = [];
  const onError = (event: ErrorEvent) => {
    if (early.length < EARLY_ERROR_LIMIT) early.push(event.error ?? event.message);
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    if (early.length < EARLY_ERROR_LIMIT) early.push(event.reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  const stopBuffering = () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };

  const ready = new Promise<boolean>((resolve) => {
    schedule(() => {
      load()
        .then((sdk) => {
          stopBuffering();
          if (!initSentry(sdk)) return resolve(false);
          sentry = sdk;
          for (const error of early.splice(0)) sdk.captureException(error);
          resolve(true);
        })
        .catch(() => {
          // Monitoring must never break the page; drop the buffer and carry on.
          stopBuffering();
          early.length = 0;
          resolve(false);
        });
    });
  });

  currentReady = ready;
  return {
    ready,
    onRouterTransitionStart: (href, navigationType) =>
      sentry?.captureRouterTransitionStart(href, navigationType),
  };
}
