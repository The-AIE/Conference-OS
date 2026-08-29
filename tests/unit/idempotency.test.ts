/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  idempotencyClaimCreate: vi.fn(),
  idempotencyClaimCreateMany: vi.fn(),
  idempotencyClaimUpdateMany: vi.fn(),
  idempotencyClaimDeleteMany: vi.fn(),
  idempotencyClaimFindUnique: vi.fn(),
}));

// Codex review, #F-4 §3 MUST-FIX: every existing test exercised only
// createMemoryIdempotencyStore, so a bug in the PRODUCTION Prisma store's
// query shape (e.g. losing claimedAt from a where-clause) could regress
// silently while the whole suite stayed green. Mocked here so
// prismaIdempotencyStore's actual generated Prisma calls can be asserted
// on directly. No existing test touches prismaIdempotencyStore (they all
// pass an explicit in-memory `store` option), so mocking @/lib/db for the
// whole file is safe.
vi.mock("@/lib/db", () => ({
  prisma: {
    idempotencyClaim: {
      create: mocks.idempotencyClaimCreate,
      createMany: mocks.idempotencyClaimCreateMany,
      updateMany: mocks.idempotencyClaimUpdateMany,
      deleteMany: mocks.idempotencyClaimDeleteMany,
      findUnique: mocks.idempotencyClaimFindUnique,
    },
  },
}));

import {
  createMemoryIdempotencyStore,
  hashIdempotencyPayload,
  IdempotencyInProgressError,
  IdempotencyKeyConflictError,
  IDEMPOTENCY_RETENTION_DAYS,
  prismaIdempotencyStore,
  pruneIdempotencyClaims,
  stableStringify,
  withIdempotency,
} from "@/lib/idempotency";

describe("stableStringify / hashIdempotencyPayload (payload binding)", () => {
  it("canonicalizes object key order so equivalent payloads share a hash", () => {
    const a = hashIdempotencyPayload({ b: 2, a: 1, nested: { z: 9, y: 8 } });
    const b = hashIdempotencyPayload({ a: 1, nested: { y: 8, z: 9 }, b: 2 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it("distinguishes different payloads", () => {
    expect(hashIdempotencyPayload({ amount: 10 })).not.toBe(
      hashIdempotencyPayload({ amount: 11 })
    );
  });

  it("preserves array order", () => {
    expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
  });

  // Codex review, #F-4 §3 MUST-FIX: canonicalization previously coerced
  // bigint/non-finite-number/undefined into plain JSON-string text
  // indistinguishable from a real string payload of the same content,
  // silently breaking the "same key, different payload -> 409" contract.
  it("does not collide a bigint with a string of the same digits", () => {
    expect(hashIdempotencyPayload({ amount: BigInt(1) })).not.toBe(
      hashIdempotencyPayload({ amount: "1" })
    );
  });

  it("does not collide a non-finite number with its string literal", () => {
    expect(hashIdempotencyPayload({ n: Number.NaN })).not.toBe(
      hashIdempotencyPayload({ n: "NaN" })
    );
    expect(hashIdempotencyPayload({ n: Number.POSITIVE_INFINITY })).not.toBe(
      hashIdempotencyPayload({ n: "Infinity" })
    );
  });

  it("does not collide undefined with null", () => {
    expect(hashIdempotencyPayload({ coupon: undefined })).not.toBe(
      hashIdempotencyPayload({ coupon: null })
    );
  });

  // Codex cross-vendor review, re-review round 2 MUST-FIX: an earlier
  // version of this fix only tagged the non-string types that needed
  // disambiguating (bigint/non-finite-number/undefined), leaving ordinary
  // strings untagged. That meant a ordinary, valid JSON string payload
  // crafted to equal another type's tagged text would collide with that
  // type -- e.g. a ordinary string literally equal to the undefined
  // sentinel would hash the same as an actual `undefined`, silently
  // replaying instead of hitting the intended 409 conflict.
  it("does not collide a crafted string with the undefined/bigint/NaN sentinel text", () => {
    const undefinedSentinel = stableStringify(undefined);
    const bigintSentinel = stableStringify(BigInt(5));
    const nanSentinel = stableStringify(Number.NaN);

    // Extract the raw tagged text each sentinel wraps (strip the outer
    // JSON.stringify quoting) and resend it as an ORDINARY STRING payload.
    const craftedFromUndefined = JSON.parse(undefinedSentinel) as string;
    const craftedFromBigint = JSON.parse(bigintSentinel) as string;
    const craftedFromNan = JSON.parse(nanSentinel) as string;

    expect(hashIdempotencyPayload({ coupon: undefined })).not.toBe(
      hashIdempotencyPayload({ coupon: craftedFromUndefined })
    );
    expect(hashIdempotencyPayload({ amount: BigInt(5) })).not.toBe(
      hashIdempotencyPayload({ amount: craftedFromBigint })
    );
    expect(hashIdempotencyPayload({ n: Number.NaN })).not.toBe(
      hashIdempotencyPayload({ n: craftedFromNan })
    );
  });
});

describe("withIdempotency — F-4 §3 contract", () => {
  it("runs the mutation once and returns the result (happy path)", async () => {
    const store = createMemoryIdempotencyStore();
    const fn = vi.fn(async () => ({ registrationId: "reg_1" }));

    const result = await withIdempotency(
      {
        scope: "registration.create",
        key: "client-key-1",
        payload: { eventId: "evt_1", email: "a@example.com" },
        store,
      },
      fn
    );

    expect(result).toEqual({ registrationId: "reg_1" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("stores and replays a nested `undefined` field in the result as null, not the hashing sentinel", async () => {
    // Correctness lens, re-review: an earlier version of this fix reused
    // stableStringify's NUL-prefixed hash-collision tag for storing
    // results too, and only special-cased a TOP-LEVEL undefined — a
    // nested undefined (e.g. an optional field genuinely absent from a
    // charge result) fell through and leaked the internal sentinel
    // (including a raw NUL byte Postgres jsonb would reject) into the
    // stored/replayed value.
    const store = createMemoryIdempotencyStore();
    const fn = vi.fn(async () => ({
      chargeId: "ch_1",
      receiptUrl: undefined as string | undefined,
    }));
    const opts = {
      scope: "payment.charge",
      key: "nested-undefined",
      payload: { amount: 100 },
      store,
    };

    const first = await withIdempotency(opts, fn);
    // The execute path canonicalizes too (round 3 fix), so the FIRST call
    // already gets receiptUrl: null, identical to what a replay returns --
    // not the raw fn() return value with receiptUrl: undefined.
    expect(first).toEqual({ chargeId: "ch_1", receiptUrl: null });

    const row = await store.findByScopeKey(
      "payment.charge",
      "nested-undefined"
    );
    expect(row?.result).toEqual({ chargeId: "ch_1", receiptUrl: null });
    // No internal tag text (escaped or raw) anywhere in the persisted
    // value. (Codex cross-vendor review, round 3 FIX-LATER: JSON.stringify
    // always renders a NUL as the escaped 6-char sequence, never a literal
    // byte, so a check for the raw byte here was vacuously true -- check
    // the actual escaped form it renders as.)
    const serialized = JSON.stringify(row?.result);
    expect(serialized).not.toContain("idempotency:");
    expect(serialized).not.toContain("\\u0000");

    const replay = await withIdempotency(
      opts,
      vi.fn(async () => ({ should: "not-run" }))
    );
    expect(replay).toEqual({ chargeId: "ch_1", receiptUrl: null });
  });

  // Codex cross-vendor review, round 3 MUST-FIX: `out[k] = ...` on a
  // fresh `{}` triggers Object.prototype's `__proto__` SETTER the first
  // time that exact key is written, silently reassigning the
  // accumulator's prototype instead of storing the value -- corrupting
  // any result whose fn() legitimately returns a `"__proto__"` key
  // (which JSON.parse produces as an ordinary own property, not a
  // prototype override).
  it("stores a literal `__proto__` result key as an ordinary property, not a prototype reassignment", async () => {
    const store = createMemoryIdempotencyStore();
    const crafted = JSON.parse('{"__proto__":{"polluted":true},"ok":1}') as {
      ok: number;
    };
    const fn = vi.fn(async () => crafted);
    const opts = {
      scope: "payment.charge",
      key: "proto-key",
      payload: { amount: 1 },
      store,
    };

    const first = await withIdempotency(opts, fn);
    expect(Object.prototype.hasOwnProperty.call(first, "__proto__")).toBe(
      true
    );
    expect((first as Record<string, unknown>)["__proto__"]).toEqual({
      polluted: true,
    });
    expect((first as { ok: number }).ok).toBe(1);
    // The global Object.prototype itself must be untouched.
    expect(
      Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")
    ).toBe(false);

    const row = await store.findByScopeKey("payment.charge", "proto-key");
    expect(
      Object.prototype.hasOwnProperty.call(row?.result, "__proto__")
    ).toBe(true);
  });

  // Codex cross-vendor review, round 3 MUST-FIX: Array.prototype.map
  // SKIPS unset indices (holes) per spec instead of invoking the
  // callback, so a sparse array's holes silently survived into both the
  // hashed payload and the stored result -- `[]` and a length-1 sparse
  // array `[,]` (or `Array(1)`) canonicalized identically.
  it("hashes a sparse array payload differently from an empty array", () => {
    const sparse: unknown[] = [, ];
    expect(hashIdempotencyPayload({ items: sparse })).not.toBe(
      hashIdempotencyPayload({ items: [] })
    );
  });

  it("canonicalizes a sparse result array's holes to null instead of preserving the hole", async () => {
    const store = createMemoryIdempotencyStore();
    const sparse: Array<number | undefined> = [1, , 3];
    const fn = vi.fn(async () => ({ slots: sparse }));
    const opts = {
      scope: "payment.charge",
      key: "sparse-array",
      payload: { amount: 1 },
      store,
    };

    const first = await withIdempotency(opts, fn);
    expect(first).toEqual({ slots: [1, null, 3] });
    expect(1 in (first as { slots: unknown[] }).slots).toBe(true);
  });

  it("replays a COMPLETED claim without re-invoking the wrapped function", async () => {
    const store = createMemoryIdempotencyStore();
    const fn = vi.fn(async () => ({ ok: true, n: 42 }));
    const opts = {
      scope: "payment.charge",
      key: "idem-abc",
      payload: { amount: 2500, currency: "usd" },
      store,
    };

    const first = await withIdempotency(opts, fn);
    const second = await withIdempotency(opts, fn);

    expect(first).toEqual({ ok: true, n: 42 });
    expect(second).toEqual({ ok: true, n: 42 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("rejects same (scope, key) with a different payload (409 conflict)", async () => {
    const store = createMemoryIdempotencyStore();
    const fn = vi.fn(async () => ({ charged: true }));

    await withIdempotency(
      {
        scope: "payment.charge",
        key: "same-key",
        payload: { amount: 100 },
        store,
      },
      fn
    );

    await expect(
      withIdempotency(
        {
          scope: "payment.charge",
          key: "same-key",
          payload: { amount: 999 },
          store,
        },
        fn
      )
    ).rejects.toBeInstanceOf(IdempotencyKeyConflictError);

    await expect(
      withIdempotency(
        {
          scope: "payment.charge",
          key: "same-key",
          payload: { amount: 999 },
          store,
        },
        fn
      )
    ).rejects.toMatchObject({ httpStatus: 409 });

    // Original result preserved; conflict path must not re-execute.
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("treats different scopes with the same key as separate operations", async () => {
    const store = createMemoryIdempotencyStore();
    const regFn = vi.fn(async () => ({ kind: "registration" }));
    const payFn = vi.fn(async () => ({ kind: "payment" }));

    const reg = await withIdempotency(
      {
        scope: "registration.create",
        key: "shared-client-key",
        payload: { x: 1 },
        store,
      },
      regFn
    );
    const pay = await withIdempotency(
      {
        scope: "payment.charge",
        key: "shared-client-key",
        payload: { x: 1 },
        store,
      },
      payFn
    );

    expect(reg).toEqual({ kind: "registration" });
    expect(pay).toEqual({ kind: "payment" });
    expect(regFn).toHaveBeenCalledTimes(1);
    expect(payFn).toHaveBeenCalledTimes(1);
  });

  it("makes a FAILED claim retryable (same payload re-executes after failure)", async () => {
    const store = createMemoryIdempotencyStore();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("stripe timeout"))
      .mockResolvedValueOnce({ charged: true });

    const opts = {
      scope: "payment.charge",
      key: "retry-me",
      payload: { amount: 500 },
      store,
    };

    await expect(withIdempotency(opts, fn)).rejects.toThrow("stripe timeout");
    expect(fn).toHaveBeenCalledTimes(1);

    const result = await withIdempotency(opts, fn);
    expect(result).toEqual({ charged: true });
    expect(fn).toHaveBeenCalledTimes(2);

    // Third call is a pure replay — no third execution.
    const replay = await withIdempotency(opts, fn);
    expect(replay).toEqual({ charged: true });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("does not mark FAILED (and does not enable a duplicate re-run) when fn() succeeds but store.complete() throws", async () => {
    // Codex review, #F-4 §3 MUST-FIX: fn() and store.complete() were in the
    // same try/catch, so a persistence-layer failure AFTER a successful
    // mutation (e.g. a Stripe charge) was reported as FAILED, and an
    // immediate same-payload retry would reclaim and re-run fn() —
    // duplicating a side effect that already succeeded.
    const inner = createMemoryIdempotencyStore();
    let failOnce = true;
    const store = {
      ...inner,
      async complete(input: Parameters<typeof inner.complete>[0]) {
        if (failOnce) {
          failOnce = false;
          throw new Error("db connection dropped");
        }
        return inner.complete(input);
      },
    };

    const fn = vi.fn(async () => ({ charged: true }));
    const opts = {
      scope: "payment.charge",
      key: "complete-persist-fails",
      payload: { amount: 500 },
      store,
    };

    // fn() ran and succeeded; the thrown error is complete()'s, not fn()'s,
    // and must propagate as-is rather than being masked as a fn() failure.
    await expect(withIdempotency(opts, fn)).rejects.toThrow(
      "db connection dropped"
    );
    expect(fn).toHaveBeenCalledTimes(1);

    // The row must NOT have been marked FAILED — it stays CLAIMED (the
    // persistence write never landed), so a same-payload retry within
    // staleClaimMs polls/waits rather than immediately reclaiming and
    // re-running fn() a second time.
    const row = await inner.findByScopeKey(
      "payment.charge",
      "complete-persist-fails"
    );
    expect(row?.status).toBe("CLAIMED");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("marks the claim FAILED (not stuck CLAIMED) when fn() throws `undefined`", async () => {
    // CodeRabbit review: JSON.stringify(undefined) returns `undefined`
    // (not a string, doesn't throw), so errorMessage() used to return
    // `undefined` for a `throw undefined`. store.fail's `.slice()` call
    // on that then threw a TypeError, which the bookkeeping catch
    // swallowed -- leaving the row stuck CLAIMED instead of FAILED.
    const store = createMemoryIdempotencyStore();
    const fn = vi.fn(async () => {
      throw undefined;
    });
    const opts = {
      scope: "payment.charge",
      key: "throws-undefined",
      payload: { amount: 1 },
      store,
    };

    await expect(withIdempotency(opts, fn)).rejects.toBeUndefined();

    const row = await store.findByScopeKey(
      "payment.charge",
      "throws-undefined"
    );
    expect(row?.status).toBe("FAILED");
    expect(row?.lastError).toBe("undefined");
  });

  it("does not permanently stick after failure when the payload matches", async () => {
    const store = createMemoryIdempotencyStore();
    let attempts = 0;
    const fn = vi.fn(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error(`transient-${attempts}`);
      return { ok: true };
    });
    const opts = {
      scope: "sms.send",
      key: "msg-1",
      payload: { to: "+15551212", body: "hi" },
      store,
    };

    await expect(withIdempotency(opts, fn)).rejects.toThrow("transient-1");
    await expect(withIdempotency(opts, fn)).rejects.toThrow("transient-2");
    await expect(withIdempotency(opts, fn)).resolves.toEqual({ ok: true });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("runs only one execution under concurrent same-key calls; both get the same result", async () => {
    const store = createMemoryIdempotencyStore();
    let resolveWork!: (value: { token: string }) => void;
    const work = new Promise<{ token: string }>((resolve) => {
      resolveWork = resolve;
    });
    const fn = vi.fn(async () => work);

    const opts = {
      scope: "registration.create",
      key: "concurrent-key",
      payload: { eventId: "evt_1" },
      store,
      wait: { pollIntervalMs: 5, timeoutMs: 5_000 },
    };

    // Start first call — it claims and blocks inside fn.
    const p1 = withIdempotency(opts, fn);

    // Yield so createClaim + fn() start before the second caller races.
    await new Promise((r) => setImmediate(r));
    expect(fn).toHaveBeenCalledTimes(1);

    // Second concurrent caller: unique insert loses → polls for COMPLETED.
    const p2 = withIdempotency(opts, fn);

    // Give the waiter a poll cycle while still in-flight.
    await new Promise((r) => setTimeout(r, 20));
    expect(fn).toHaveBeenCalledTimes(1);

    resolveWork({ token: "once-only" });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ token: "once-only" });
    expect(r2).toEqual({ token: "once-only" });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("starts two concurrent callers before either completes and still executes once", async () => {
    const store = createMemoryIdempotencyStore();
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const fn = vi.fn(async () => {
      started += 1;
      await gate;
      return { started };
    });

    const opts = {
      scope: "consent.record",
      key: "race-key",
      payload: { subjectId: "u1" },
      store,
      wait: { pollIntervalMs: 5, timeoutMs: 5_000 },
    };

    const p1 = withIdempotency(opts, fn);
    const p2 = withIdempotency(opts, fn);

    // Wait until exactly one execution has entered fn.
    for (let i = 0; i < 50 && started === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(started).toBe(1);
    expect(fn).toHaveBeenCalledTimes(1);

    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ started: 1 });
    expect(r2).toEqual({ started: 1 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("rejects concurrent different-payload reuse while the first is in flight", async () => {
    const store = createMemoryIdempotencyStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fn = vi.fn(async () => {
      await gate;
      return { ok: true };
    });

    const p1 = withIdempotency(
      {
        scope: "payment.charge",
        key: "inflight-conflict",
        payload: { amount: 1 },
        store,
        wait: { pollIntervalMs: 5, timeoutMs: 2_000 },
      },
      fn
    );

    await new Promise((r) => setImmediate(r));

    await expect(
      withIdempotency(
        {
          scope: "payment.charge",
          key: "inflight-conflict",
          payload: { amount: 2 },
          store,
          wait: { pollIntervalMs: 5, timeoutMs: 2_000 },
        },
        fn
      )
    ).rejects.toBeInstanceOf(IdempotencyKeyConflictError);

    release();
    await expect(p1).resolves.toEqual({ ok: true });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("times out waiting for a stuck non-stale CLAIMED row", async () => {
    const store = createMemoryIdempotencyStore();
    // Manually plant an in-flight claim that never completes.
    await store.createClaim({
      scope: "job.run",
      idempotencyKey: "stuck",
      requestHash: hashIdempotencyPayload({ n: 1 }),
      claimedAt: new Date(),
    });

    await expect(
      withIdempotency(
        {
          scope: "job.run",
          key: "stuck",
          payload: { n: 1 },
          store,
          wait: { pollIntervalMs: 5, timeoutMs: 40 },
          staleClaimMs: 60_000,
        },
        async () => ({ should: "not-run" })
      )
    ).rejects.toBeInstanceOf(IdempotencyInProgressError);
  });

  it("reclaims a stale CLAIMED row so a crash mid-flight is not permanent", async () => {
    const store = createMemoryIdempotencyStore();
    const old = new Date(Date.now() - 60_000);
    await store.createClaim({
      scope: "job.run",
      idempotencyKey: "stale",
      requestHash: hashIdempotencyPayload({ n: 1 }),
      claimedAt: old,
    });

    const fn = vi.fn(async () => ({ recovered: true }));
    const result = await withIdempotency(
      {
        scope: "job.run",
        key: "stale",
        payload: { n: 1 },
        store,
        staleClaimMs: 1_000,
        wait: { pollIntervalMs: 5, timeoutMs: 2_000 },
      },
      fn
    );

    expect(result).toEqual({ recovered: true });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  /**
   * Atomicity race: reclaim refreshes claimedAt (fencing token) but keeps
   * the same row id. complete/fail must gate on claimedAt so a superseded
   * original holder cannot overwrite the reclaiming caller's persisted
   * result when its late complete finally runs.
   */
  it("fencing token: late original complete cannot overwrite a reclaimed result", async () => {
    const store = createMemoryIdempotencyStore();
    let releaseOriginal!: (value: { who: string }) => void;
    const originalWork = new Promise<{ who: string }>((resolve) => {
      releaseOriginal = resolve;
    });

    let originalEntered = false;
    const originalFn = vi.fn(async () => {
      originalEntered = true;
      return originalWork;
    });

    let nowMs = Date.now();
    const now = () => new Date(nowMs);

    const opts = {
      scope: "race.fence",
      key: "fence-key",
      payload: { n: 1 },
      store,
      staleClaimMs: 100,
      wait: { pollIntervalMs: 5, timeoutMs: 5_000 },
      now,
    };

    // Original claims and blocks inside fn().
    const p1 = withIdempotency(opts, originalFn);
    await new Promise((r) => setImmediate(r));
    expect(originalEntered).toBe(true);
    expect(originalFn).toHaveBeenCalledTimes(1);

    // Advance past staleClaimMs so a same-payload retry may reclaim.
    nowMs += 200;

    // Reclaiming caller wins reclaim, runs fn, completes first.
    const reclaimerFn = vi.fn(async () => ({ who: "reclaimer" }));
    const r2 = await withIdempotency(opts, reclaimerFn);
    expect(r2).toEqual({ who: "reclaimer" });
    expect(reclaimerFn).toHaveBeenCalledTimes(1);

    let row = await store.findByScopeKey("race.fence", "fence-key");
    expect(row?.status).toBe("COMPLETED");
    expect(row?.result).toEqual({ who: "reclaimer" });

    // Original finally resolves and attempts store.complete with its stale
    // claimedAt fencing token — must not clobber the reclaimed result.
    releaseOriginal({ who: "original" });
    const r1 = await p1;
    // Superseded caller still returns its own fn() result to its caller.
    expect(r1).toEqual({ who: "original" });

    row = await store.findByScopeKey("race.fence", "fence-key");
    expect(row?.status).toBe("COMPLETED");
    expect(row?.result).toEqual({ who: "reclaimer" });

    // Subsequent replay must return the reclaiming caller's result.
    const replayFn = vi.fn(async () => ({ who: "should-not-run" }));
    const replay = await withIdempotency(opts, replayFn);
    expect(replay).toEqual({ who: "reclaimer" });
    expect(replayFn).not.toHaveBeenCalled();
  });

  it("fencing token: late original fail cannot overwrite a reclaimed COMPLETED result", async () => {
    const store = createMemoryIdempotencyStore();
    let rejectOriginal!: (err: Error) => void;
    const originalWork = new Promise<{ who: string }>((_resolve, reject) => {
      rejectOriginal = reject;
    });

    const originalFn = vi.fn(async () => originalWork);

    let nowMs = Date.now();
    const now = () => new Date(nowMs);

    const opts = {
      scope: "race.fence-fail",
      key: "fence-fail-key",
      payload: { n: 1 },
      store,
      staleClaimMs: 100,
      wait: { pollIntervalMs: 5, timeoutMs: 5_000 },
      now,
    };

    const p1 = withIdempotency(opts, originalFn);
    await new Promise((r) => setImmediate(r));
    expect(originalFn).toHaveBeenCalledTimes(1);

    nowMs += 200;

    const reclaimerFn = vi.fn(async () => ({ who: "reclaimer" }));
    await expect(withIdempotency(opts, reclaimerFn)).resolves.toEqual({
      who: "reclaimer",
    });

    rejectOriginal(new Error("original-late-fail"));
    await expect(p1).rejects.toThrow("original-late-fail");

    // Late fail from the superseded holder must not flip COMPLETED → FAILED.
    const row = await store.findByScopeKey("race.fence-fail", "fence-fail-key");
    expect(row?.status).toBe("COMPLETED");
    expect(row?.result).toEqual({ who: "reclaimer" });
  });

  it("fencing token: original complete first (no-op) then reclaimer complete wins", async () => {
    const store = createMemoryIdempotencyStore();
    let releaseOriginal!: (value: { who: string }) => void;
    let releaseReclaimer!: (value: { who: string }) => void;
    const originalWork = new Promise<{ who: string }>((resolve) => {
      releaseOriginal = resolve;
    });
    const reclaimerWork = new Promise<{ who: string }>((resolve) => {
      releaseReclaimer = resolve;
    });

    const originalFn = vi.fn(async () => originalWork);
    const reclaimerFn = vi.fn(async () => reclaimerWork);

    let nowMs = Date.now();
    const now = () => new Date(nowMs);

    const opts = {
      scope: "race.fence-order",
      key: "fence-order-key",
      payload: { n: 1 },
      store,
      staleClaimMs: 100,
      wait: { pollIntervalMs: 5, timeoutMs: 5_000 },
      now,
    };

    // Original holds the claim mid-flight.
    const p1 = withIdempotency(opts, originalFn);
    await new Promise((r) => setImmediate(r));
    expect(originalFn).toHaveBeenCalledTimes(1);

    // Reclaim while original is still running; reclaimer also holds mid-flight.
    nowMs += 200;
    const p2 = withIdempotency(opts, reclaimerFn);
    for (let i = 0; i < 50 && reclaimerFn.mock.calls.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(reclaimerFn).toHaveBeenCalledTimes(1);

    // Inverse ordering: original resolves first — its complete is fenced out.
    releaseOriginal({ who: "original" });
    const r1 = await p1;
    expect(r1).toEqual({ who: "original" });

    let row = await store.findByScopeKey("race.fence-order", "fence-order-key");
    // Still CLAIMED under the reclaimer (original complete no-op'd).
    expect(row?.status).toBe("CLAIMED");
    expect(row?.result).toBeNull();

    // Reclaimer completes second and owns the persisted result.
    releaseReclaimer({ who: "reclaimer" });
    const r2 = await p2;
    expect(r2).toEqual({ who: "reclaimer" });

    row = await store.findByScopeKey("race.fence-order", "fence-order-key");
    expect(row?.status).toBe("COMPLETED");
    expect(row?.result).toEqual({ who: "reclaimer" });

    const replay = await withIdempotency(
      opts,
      vi.fn(async () => ({ who: "should-not-run" }))
    );
    expect(replay).toEqual({ who: "reclaimer" });
  });

  it("fencing token: original fail (inverse order) cannot overwrite a still-CLAIMED reclaimer", async () => {
    // Codex review, #F-4 §3 MUST-FIX: the existing "late original fail"
    // test only exercises FORWARD order (reclaimer completes first, then
    // the original's stale fail() arrives) — at that point status alone
    // (COMPLETED, not CLAIMED) already blocks the stale fail() via the
    // store's status check, so it never actually isolates the claimedAt
    // fencing token for the fail() path the way the equivalent complete()
    // inverse-order test above does. This test uses INVERSE order (the
    // reclaimer is still mid-flight, CLAIMED, when the original's fail()
    // arrives), so only claimedAt — not status — can be the thing that
    // blocks it.
    const store = createMemoryIdempotencyStore();
    let rejectOriginal!: (err: Error) => void;
    let releaseReclaimer!: (value: { who: string }) => void;
    const originalWork = new Promise<{ who: string }>((_resolve, reject) => {
      rejectOriginal = reject;
    });
    const reclaimerWork = new Promise<{ who: string }>((resolve) => {
      releaseReclaimer = resolve;
    });

    const originalFn = vi.fn(async () => originalWork);
    const reclaimerFn = vi.fn(async () => reclaimerWork);

    let nowMs = Date.now();
    const now = () => new Date(nowMs);

    const opts = {
      scope: "race.fence-fail-order",
      key: "fence-fail-order-key",
      payload: { n: 1 },
      store,
      staleClaimMs: 100,
      wait: { pollIntervalMs: 5, timeoutMs: 5_000 },
      now,
    };

    // Original holds the claim mid-flight.
    const p1 = withIdempotency(opts, originalFn);
    await new Promise((r) => setImmediate(r));
    expect(originalFn).toHaveBeenCalledTimes(1);

    // Reclaim while original is still running; reclaimer also holds
    // mid-flight (not yet completed) — status is CLAIMED for both at this
    // point, so only the fencing token can distinguish them.
    nowMs += 200;
    const p2 = withIdempotency(opts, reclaimerFn);
    for (let i = 0; i < 50 && reclaimerFn.mock.calls.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(reclaimerFn).toHaveBeenCalledTimes(1);

    // Original's fn() rejects now, while the reclaimer is still CLAIMED —
    // its fail() carries the stale claimedAt fencing token and must no-op.
    rejectOriginal(new Error("original-late-fail"));
    await expect(p1).rejects.toThrow("original-late-fail");

    let row = await store.findByScopeKey(
      "race.fence-fail-order",
      "fence-fail-order-key"
    );
    // Still CLAIMED under the reclaimer — original's fail() was fenced out,
    // not merely blocked by a status mismatch (status was CLAIMED for both).
    expect(row?.status).toBe("CLAIMED");

    // Reclaimer completes and its result is what persists.
    releaseReclaimer({ who: "reclaimer" });
    const r2 = await p2;
    expect(r2).toEqual({ who: "reclaimer" });

    row = await store.findByScopeKey(
      "race.fence-fail-order",
      "fence-fail-order-key"
    );
    expect(row?.status).toBe("COMPLETED");
    expect(row?.result).toEqual({ who: "reclaimer" });
  });

  it("requires non-empty scope and key", async () => {
    const store = createMemoryIdempotencyStore();
    await expect(
      withIdempotency(
        { scope: " ", key: "k", payload: {}, store },
        async () => 1
      )
    ).rejects.toThrow(/scope is required/);
    await expect(
      withIdempotency(
        { scope: "s", key: "", payload: {}, store },
        async () => 1
      )
    ).rejects.toThrow(/key is required/);
  });
});

describe("pruneIdempotencyClaims (retention)", () => {
  it("documents the default retention window", () => {
    expect(IDEMPOTENCY_RETENTION_DAYS).toBe(30);
  });

  it("deletes only rows older than the retention window", async () => {
    const store = createMemoryIdempotencyStore();
    const now = new Date("2026-08-10T12:00:00.000Z");

    // Old completed claim
    const claimedAt = new Date("2026-07-01T00:00:00.000Z");
    const created = await store.createClaim({
      scope: "old.scope",
      idempotencyKey: "old-key",
      requestHash: hashIdempotencyPayload({ a: 1 }),
      claimedAt,
    });
    await store.complete({
      id: created.id,
      claimedAt: created.claimedAt,
      result: { done: true },
      completedAt: new Date("2026-07-01T00:00:01.000Z"),
    });

    // Fresh claim
    await store.createClaim({
      scope: "new.scope",
      idempotencyKey: "new-key",
      requestHash: hashIdempotencyPayload({ a: 1 }),
      claimedAt: new Date("2026-08-09T00:00:00.000Z"),
    });

    const deleted = await pruneIdempotencyClaims({
      store,
      retentionDays: 30,
      now: () => now,
    });

    expect(deleted).toBe(1);
    expect(await store.findByScopeKey("old.scope", "old-key")).toBeNull();
    expect(await store.findByScopeKey("new.scope", "new-key")).not.toBeNull();
  });

  it("does not delete an actively-reclaimed CLAIMED row whose original createdAt is old", async () => {
    // Codex review, #F-4 §3 MUST-FIX: reclaim() refreshes claimedAt but
    // never createdAt, so a row that was legitimately reclaimed TODAY (and
    // is actively CLAIMED right now) still carries a 30+ day-old
    // createdAt from when it was first inserted — pruning on createdAt
    // alone would delete an in-flight claim out from under its holder.
    const store = createMemoryIdempotencyStore();
    const oldCreatedAt = new Date("2026-07-01T00:00:00.000Z");
    const payload = { a: 1 };
    const requestHash = hashIdempotencyPayload(payload);

    const created = await store.createClaim({
      scope: "old.reclaimed",
      idempotencyKey: "old-key",
      requestHash,
      claimedAt: oldCreatedAt,
    });
    await store.fail({
      id: created.id,
      claimedAt: created.claimedAt,
      lastError: "boom",
    });

    // Reclaim it "today" — claimedAt refreshes, createdAt does not.
    const now = new Date("2026-08-10T12:00:00.000Z");
    const reclaimed = await store.reclaim({
      scope: "old.reclaimed",
      idempotencyKey: "old-key",
      requestHash,
      claimedAt: now,
      staleBefore: new Date(now.getTime() - 100),
    });
    expect(reclaimed).not.toBeNull();

    // A prune sweep against the 30-day retention window must NOT delete
    // this row — it's actively CLAIMED right now; only its original
    // createdAt is old.
    const deleted = await pruneIdempotencyClaims({
      store,
      retentionDays: 30,
      now: () => now,
    });
    expect(deleted).toBe(0);
    const row = await store.findByScopeKey("old.reclaimed", "old-key");
    expect(row?.status).toBe("CLAIMED");
  });
});

describe("prismaIdempotencyStore (production query shape)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reclaim()'s follow-up findUnique is fenced on its own just-written claimedAt", async () => {
    // Codex cross-vendor review, round 3 MUST-FIX: without this fencing,
    // an implausible-but-possible pause between reclaim()'s own updateMany
    // succeeding and this read could let a DIFFERENT caller reclaim the
    // row again in between, and this call would read back that OTHER
    // caller's fencing token as if it were its own.
    mocks.idempotencyClaimUpdateMany.mockResolvedValue({ count: 1 });
    const claimedAt = new Date("2026-08-10T00:00:00.000Z");
    mocks.idempotencyClaimFindUnique.mockResolvedValue({
      id: "claim_1",
      claimedAt,
    });

    await prismaIdempotencyStore.reclaim({
      scope: "payment.charge",
      idempotencyKey: "k1",
      requestHash: "hash1",
      claimedAt,
      staleBefore: new Date("2026-08-09T23:45:00.000Z"),
    });

    expect(mocks.idempotencyClaimFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          scope_idempotencyKey: {
            scope: "payment.charge",
            idempotencyKey: "k1",
          },
          claimedAt,
        }),
      })
    );
  });

  it("reclaim() returns null if another caller's reclaim wins the race before the follow-up read", async () => {
    mocks.idempotencyClaimUpdateMany.mockResolvedValue({ count: 1 });
    // Simulates a different caller's claimedAt having already overwritten
    // ours by the time the follow-up read runs -- the fenced where-clause
    // (claimedAt: input.claimedAt) matches zero rows, so Prisma's
    // findUnique returns null.
    mocks.idempotencyClaimFindUnique.mockResolvedValue(null);

    const result = await prismaIdempotencyStore.reclaim({
      scope: "payment.charge",
      idempotencyKey: "k1",
      requestHash: "hash1",
      claimedAt: new Date("2026-08-10T00:00:00.000Z"),
      staleBefore: new Date("2026-08-09T23:45:00.000Z"),
    });

    expect(result).toBeNull();
  });

  it("complete() fences its updateMany on id + status=CLAIMED + claimedAt", async () => {
    mocks.idempotencyClaimUpdateMany.mockResolvedValue({ count: 1 });
    const claimedAt = new Date("2026-08-10T00:00:00.000Z");
    const completedAt = new Date("2026-08-10T00:00:01.000Z");

    await prismaIdempotencyStore.complete({
      id: "claim_1",
      claimedAt,
      result: { charged: true },
      completedAt,
    });

    expect(mocks.idempotencyClaimUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "claim_1", status: "CLAIMED", claimedAt },
        data: expect.objectContaining({ status: "COMPLETED" }),
      })
    );
  });

  it("fail() fences its updateMany on id + status=CLAIMED + claimedAt", async () => {
    mocks.idempotencyClaimUpdateMany.mockResolvedValue({ count: 1 });
    const claimedAt = new Date("2026-08-10T00:00:00.000Z");

    await prismaIdempotencyStore.fail({
      id: "claim_1",
      claimedAt,
      lastError: "boom",
    });

    expect(mocks.idempotencyClaimUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "claim_1", status: "CLAIMED", claimedAt },
        data: expect.objectContaining({ status: "FAILED" }),
      })
    );
  });

  it("deleteOlderThan() only matches terminal rows on createdAt, and CLAIMED rows on claimedAt", async () => {
    mocks.idempotencyClaimDeleteMany.mockResolvedValue({ count: 3 });
    const olderThan = new Date("2026-07-10T00:00:00.000Z");

    await prismaIdempotencyStore.deleteOlderThan(olderThan);

    expect(mocks.idempotencyClaimDeleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            status: { in: ["COMPLETED", "FAILED"] },
            createdAt: { lt: olderThan },
          },
          { status: "CLAIMED", claimedAt: { lt: olderThan } },
        ],
      },
    });
  });

  it("createClaim() on a duplicate (scope, key) does not call create() (no P2002 log)", async () => {
    mocks.idempotencyClaimCreateMany.mockResolvedValue({ count: 0 });

    await expect(
      prismaIdempotencyStore.createClaim({
        scope: "payment.charge",
        idempotencyKey: "dup-key",
        requestHash: "hash1",
        claimedAt: new Date("2026-08-10T00:00:00.000Z"),
      })
    ).rejects.toMatchObject({ code: "P2002" });

    expect(mocks.idempotencyClaimCreate).not.toHaveBeenCalled();
    expect(mocks.idempotencyClaimCreateMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          scope: "payment.charge",
          idempotencyKey: "dup-key",
          requestHash: "hash1",
          status: "CLAIMED",
        }),
      ],
      skipDuplicates: true,
    });
  });
});
