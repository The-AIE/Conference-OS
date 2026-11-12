/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve with `promise`'s value, or with `fallback` once `ms` passes. The
 * caller always gets an answer in time; slow work is left to finish on its
 * own and its late result or error is dropped.
 *
 * Used where an unanswered call would block something else, e.g. a Server
 * Action that must settle so the browser's one-at-a-time action queue moves.
 */
export function settleWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}
