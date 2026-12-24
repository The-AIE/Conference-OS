/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve with the work's value, or with `fallback` once `ms` passes. The
 * caller always gets an answer in time. At the deadline the signal passed to
 * `work` is aborted and `onTimeout` runs, so the work can stop before its next
 * step (it should check `signal.aborted` between awaits); its late result or
 * error is dropped.
 *
 * Used where an unanswered call would block something else, e.g. a Server
 * Action that must settle so the browser's one-at-a-time action queue moves.
 */
export function settleWithin<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  fallback: T,
  opts: { onTimeout?: () => void } = {},
): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      opts.onTimeout?.();
      resolve(fallback);
    }, ms);
    let promise: Promise<T>;
    try {
      promise = work(controller.signal);
    } catch (error) {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
