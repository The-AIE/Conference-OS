/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * The display snapshot behind Site Admin → Users & roles, with a HARD age
 * bound.
 *
 * Why not `unstable_cache`: once its revalidate window passes, Next serves
 * the old value and refreshes in the background, and a refresh that throws is
 * swallowed. A failing identity provider could then keep an old "complete"
 * scan on screen with no warning, for as long as it kept failing (#2015
 * review, P1-B).
 *
 * This store is a per-instance memo with explicit age checks:
 * - A snapshot no older than `maxAgeMs` is served as is.
 * - An older one is never served silently: `read()` awaits a fresh scan.
 * - If that scan throws, the last snapshot comes back as `stale`, with its
 *   `scannedAt` and the error, so the page can say so.
 * - A scan that succeeds is still checked against its START time once it
 *   returns. If more than `maxAgeMs` passed, accounts read early may have
 *   changed before it finished, so it comes back as `stale` (reason
 *   `scan-too-slow`) and is never remembered as fresh (#2015 review, round 2).
 * - `invalidate()` (every write, and Rescan accounts) makes the next read scan
 *   again. A scan already running when the write happened is never remembered
 *   as fresh, because it may predate the write.
 *
 * The bound holds per server instance: each instance that serves the page
 * rescans once its snapshot is older than `maxAgeMs`.
 *
 * Pure: no Clerk, Prisma, or Next imports, and the clock is injectable.
 */

import type { SiteAccessScanResult } from "./access-directory";

/** Oldest snapshot the page may show without rescanning first. */
export const SITE_ACCESS_SNAPSHOT_MAX_AGE_MS = 5 * 60 * 1000;

export type SiteAccessSnapshot = {
  result: SiteAccessScanResult;
  /** Epoch ms when the scan that produced `result` started. */
  scannedAt: number;
};

export type SiteAccessSnapshotRead =
  | ({ kind: "fresh" } & SiteAccessSnapshot)
  /** The rescan threw; this is the last snapshot, older than the bound. */
  | ({ kind: "stale"; reason: "refresh-failed"; error: unknown } & SiteAccessSnapshot)
  /** The rescan succeeded but took longer than the bound from its start. */
  | ({ kind: "stale"; reason: "scan-too-slow" } & SiteAccessSnapshot)
  | { kind: "failed"; error: unknown };

export type SiteAccessSnapshotStore = {
  read(): Promise<SiteAccessSnapshotRead>;
  /** Next read rescans; the last snapshot stays as the stale fallback. */
  invalidate(): void;
  /** Forget everything, including the stale fallback (tests only). */
  reset(): void;
};

type StoredSnapshot = SiteAccessSnapshot & {
  generation: number;
  sequence: number;
  /** Finished more than `maxAgeMs` after it started: never fresh. */
  tooSlow: boolean;
};

export function createSiteAccessSnapshotStore(options: {
  scan: () => Promise<SiteAccessScanResult>;
  now?: () => number;
  maxAgeMs?: number;
}): SiteAccessSnapshotStore {
  const now = options.now ?? (() => Date.now());
  const maxAgeMs = options.maxAgeMs ?? SITE_ACCESS_SNAPSHOT_MAX_AGE_MS;

  /** Newest scan result, fresh or not. The stale fallback reads this. */
  let snapshot: StoredSnapshot | null = null;
  /** Bumped by invalidate(); only a snapshot from this generation is fresh. */
  let generation = 0;
  /** Order scans by when they started, without trusting the wall clock. */
  let sequence = 0;
  let inflight: { generation: number; promise: Promise<SiteAccessSnapshot> } | null =
    null;

  function isFresh(candidate: StoredSnapshot): boolean {
    if (candidate.generation !== generation) return false;
    if (candidate.tooSlow) return false;
    const age = now() - candidate.scannedAt;
    // A snapshot from the future (clock moved back) is treated as expired.
    return age >= 0 && age <= maxAgeMs;
  }

  function scanFresh(): Promise<SiteAccessSnapshot> {
    // Concurrent readers share one scan, but never one started before a write.
    if (inflight && inflight.generation === generation) return inflight.promise;

    const startedGeneration = generation;
    const startedSequence = ++sequence;
    const scannedAt = now();
    const promise = Promise.resolve()
      .then(() => options.scan())
      .then((result) => {
        // Keep the most recently STARTED scan. One that started before a write
        // is kept only as the stale fallback (its generation is no longer fresh).
        if (!snapshot || snapshot.sequence < startedSequence) {
          snapshot = {
            result,
            scannedAt,
            generation: startedGeneration,
            sequence: startedSequence,
            tooSlow: now() - scannedAt > maxAgeMs,
          };
        }
        return { result, scannedAt };
      });

    const entry = { generation: startedGeneration, promise };
    inflight = entry;
    const clear = () => {
      if (inflight === entry) inflight = null;
    };
    promise.then(clear, clear);
    return promise;
  }

  return {
    async read() {
      const current = snapshot;
      if (current && isFresh(current)) {
        return { kind: "fresh", result: current.result, scannedAt: current.scannedAt };
      }
      try {
        const fresh = await scanFresh();
        // Age is measured from when the scan STARTED, after it returns: a slow
        // scan that succeeds is no fresher than its first page.
        if (now() - fresh.scannedAt > maxAgeMs) {
          return {
            kind: "stale",
            reason: "scan-too-slow",
            result: fresh.result,
            scannedAt: fresh.scannedAt,
          };
        }
        return { kind: "fresh", result: fresh.result, scannedAt: fresh.scannedAt };
      } catch (error) {
        const last = snapshot;
        if (last) {
          return {
            kind: "stale",
            reason: "refresh-failed",
            result: last.result,
            scannedAt: last.scannedAt,
            error,
          };
        }
        return { kind: "failed", error };
      }
    },
    invalidate() {
      generation += 1;
    },
    reset() {
      generation += 1;
      snapshot = null;
      inflight = null;
    },
  };
}
