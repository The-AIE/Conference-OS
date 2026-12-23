/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Coordinate real database reads; the deadline fails, never releases a successful race. */
export function readBarrier(parties = 2) {
  let arrivals = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return async () => {
    if (++arrivals === parties) release();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([ready, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Database read barrier timed out")), 3000);
      })]);
    } finally { clearTimeout(timer); }
  };
}

/** Only wrap the outer test, never the production operation or transaction callback. */
export function privateProof<Args extends unknown[]>(work: (...args: Args) => Promise<void>) {
  return async (...args: Args) => {
    try { await work(...args); }
    catch (error) {
      // Assertion diffs and Prisma errors may contain identifiers or provider data.
      const location = error instanceof Error
        ? error.stack?.match(/([\w-]+\.integration\.ts:\d+:\d+)/)?.[1] : undefined;
      throw new Error(`Transactional proof failed${location ? ` at ${location}` : ""}`);
    }
  };
}
