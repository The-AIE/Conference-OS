/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import type { SiteAccessScanResult } from "../../src/lib/access-directory";
import {
  SITE_ACCESS_SNAPSHOT_MAX_AGE_MS,
  createSiteAccessSnapshotStore,
} from "../../src/lib/access-directory-snapshot";

function scanResult(adminIds: readonly string[]): SiteAccessScanResult {
  return {
    status: "complete",
    accounts: adminIds.map((id) => ({
      id,
      email: `${id}@example.com`,
      verifiedPrimaryEmail: `${id}@example.com`,
      firstName: null,
      lastName: null,
      role: "admin",
      mcpAdmin: false,
    })),
    accountsScanned: 3660,
    pagesRead: 8,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

function setup() {
  const start = Date.UTC(2026, 8, 12, 15, 0, 0);
  let clock = start;
  const scan = vi.fn<() => Promise<SiteAccessScanResult>>();
  const store = createSiteAccessSnapshotStore({ scan, now: () => clock });
  return {
    store,
    scan,
    start,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
  };
}

describe("site access snapshot: hard age bound", () => {
  it("uses a five-minute bound", () => {
    expect(SITE_ACCESS_SNAPSHOT_MAX_AGE_MS).toBe(5 * 60 * 1000);
  });

  it("serves a fresh snapshot without rescanning, up to the age bound", async () => {
    const { store, scan, start, advance } = setup();
    const first = scanResult(["user_mark"]);
    scan.mockResolvedValue(first);

    expect(await store.read()).toEqual({ kind: "fresh", result: first, scannedAt: start });
    advance(SITE_ACCESS_SNAPSHOT_MAX_AGE_MS);
    expect(await store.read()).toEqual({ kind: "fresh", result: first, scannedAt: start });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("an expired snapshot is never served: the read waits for a fresh scan", async () => {
    const { store, scan, advance, now } = setup();
    scan.mockResolvedValueOnce(scanResult(["user_mark"]));
    await store.read();

    advance(SITE_ACCESS_SNAPSHOT_MAX_AGE_MS + 1);
    const rescan = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(rescan.promise);
    const rescannedAt = now();

    let settled = false;
    const pending = store.read().then((read) => {
      settled = true;
      return read;
    });
    await flush();
    expect(scan).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);

    const second = scanResult(["user_mark", "user_ada"]);
    rescan.resolve(second);
    expect(await pending).toEqual({ kind: "fresh", result: second, scannedAt: rescannedAt });
  });

  it("an expired snapshot plus a failing rescan comes back stale with its time and the error, never fresh", async () => {
    const { store, scan, start, advance } = setup();
    const first = scanResult(["user_mark"]);
    scan.mockResolvedValueOnce(first);
    await store.read();

    advance(SITE_ACCESS_SNAPSHOT_MAX_AGE_MS + 60_000);
    const failure = new Error("Clerk API returned 503");
    scan.mockRejectedValueOnce(failure);

    const read = await store.read();
    expect(read).toEqual({
      kind: "stale",
      reason: "refresh-failed",
      result: first,
      scannedAt: start,
      error: failure,
    });
    expect(read.kind).not.toBe("fresh");

    // The failure is not remembered: the next read tries again.
    const second = scanResult(["user_ada"]);
    scan.mockResolvedValueOnce(second);
    expect(await store.read()).toMatchObject({ kind: "fresh", result: second });
    expect(scan).toHaveBeenCalledTimes(3);
  });

  it("a failing first scan with no snapshot is reported as failed", async () => {
    const { store, scan } = setup();
    const failure = new Error("Clerk unavailable");
    scan.mockRejectedValueOnce(failure);
    expect(await store.read()).toEqual({ kind: "failed", error: failure });
  });

  it("a write invalidates the snapshot, so the next read rescans inside the age bound", async () => {
    const { store, scan, advance } = setup();
    scan.mockResolvedValueOnce(scanResult(["user_mark"]));
    await store.read();

    advance(1_000);
    store.invalidate();
    const second = scanResult(["user_mark", "user_ada"]);
    scan.mockResolvedValueOnce(second);

    expect(await store.read()).toMatchObject({ kind: "fresh", result: second });
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("after a write, a failing rescan still shows the earlier snapshot as stale, not as fresh", async () => {
    const { store, scan, start } = setup();
    const first = scanResult(["user_mark"]);
    scan.mockResolvedValueOnce(first);
    await store.read();

    store.invalidate();
    const failure = new Error("rate limited");
    scan.mockRejectedValueOnce(failure);

    expect(await store.read()).toEqual({
      kind: "stale",
      reason: "refresh-failed",
      result: first,
      scannedAt: start,
      error: failure,
    });
  });

  it("a scan already running when a write happens is not remembered as fresh", async () => {
    const { store, scan } = setup();
    const beforeWrite = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(beforeWrite.promise);
    const pending = store.read();
    await flush();

    store.invalidate();
    beforeWrite.resolve(scanResult(["user_mark"]));
    await pending;

    const afterWrite = scanResult(["user_mark", "user_ada"]);
    scan.mockResolvedValueOnce(afterWrite);
    expect(await store.read()).toMatchObject({ kind: "fresh", result: afterWrite });
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("concurrent reads share one scan", async () => {
    const { store, scan } = setup();
    const running = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(running.promise);

    const reads = [store.read(), store.read(), store.read()];
    await flush();
    running.resolve(scanResult(["user_mark"]));

    expect((await Promise.all(reads)).map((read) => read.kind)).toEqual(["fresh", "fresh", "fresh"]);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("treats a snapshot from the future (clock moved back) as expired, and keeps the rescan", async () => {
    const { store, scan, advance } = setup();
    scan.mockResolvedValueOnce(scanResult(["user_mark"]));
    await store.read();
    advance(-1);
    const second = scanResult(["user_ada"]);
    scan.mockResolvedValueOnce(second);
    expect(await store.read()).toMatchObject({ kind: "fresh", result: second });
    // The rescan is kept even though its wall-clock time is earlier.
    expect(await store.read()).toMatchObject({ kind: "fresh", result: second });
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("reset drops the stale fallback, so a failure afterwards is reported as failed", async () => {
    const { store, scan } = setup();
    scan.mockResolvedValueOnce(scanResult(["user_mark"]));
    await store.read();
    store.reset();
    const failure = new Error("down");
    scan.mockRejectedValueOnce(failure);
    expect(await store.read()).toEqual({ kind: "failed", error: failure });
  });
});

describe("site access snapshot: a slow scan that succeeds is stale (#2015 review, round 2)", () => {
  it("(a) the clock passes five minutes while the scan is pending: the result is stale, and not remembered as fresh", async () => {
    const { store, scan, start, advance } = setup();
    const running = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(running.promise);
    const pending = store.read();
    await flush();

    // Codex's reproduction: 49 pages at 6.5 s each.
    advance(318_500);
    const slow = scanResult(["user_mark"]);
    running.resolve(slow);

    const read = await pending;
    expect(read).toEqual({ kind: "stale", reason: "scan-too-slow", result: slow, scannedAt: start });
    expect(read.kind).not.toBe("fresh");

    // Never memoized as fresh: the next read scans again.
    const next = scanResult(["user_mark", "user_ada"]);
    scan.mockResolvedValueOnce(next);
    expect(await store.read()).toMatchObject({ kind: "fresh", result: next });
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it("(a) a reader that joins a running scan late is judged by the scan's start, not its own wait", async () => {
    const { store, scan, start, advance } = setup();
    const running = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(running.promise);
    const early = store.read();
    await flush();
    advance(4 * 60 * 1000);
    const late = store.read();
    await flush();
    advance(60 * 1000 + 1);
    running.resolve(scanResult(["user_mark"]));

    expect(await early).toMatchObject({ kind: "stale", reason: "scan-too-slow", scannedAt: start });
    expect(await late).toMatchObject({ kind: "stale", reason: "scan-too-slow", scannedAt: start });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("(d) a normal fast scan is still fresh and is remembered", async () => {
    const { store, scan, start, advance } = setup();
    const running = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(running.promise);
    const pending = store.read();
    await flush();
    advance(30_000);
    const quick = scanResult(["user_mark"]);
    running.resolve(quick);

    expect(await pending).toEqual({ kind: "fresh", result: quick, scannedAt: start });
    expect(await store.read()).toMatchObject({ kind: "fresh", result: quick });
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("(d) a scan that returns exactly at the bound is still fresh", async () => {
    const { store, scan, start, advance } = setup();
    const running = deferred<SiteAccessScanResult>();
    scan.mockReturnValueOnce(running.promise);
    const pending = store.read();
    await flush();
    advance(SITE_ACCESS_SNAPSHOT_MAX_AGE_MS);
    const result = scanResult(["user_mark"]);
    running.resolve(result);
    expect(await pending).toEqual({ kind: "fresh", result, scannedAt: start });
  });
});
