/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class FakePrismaClientKnownRequestError extends Error {
    code: string;
    constructor(code: string) {
      super(`Prisma error ${code}`);
      this.code = code;
    }
  }
  return {
    transaction: vi.fn(),
    FakePrismaClientKnownRequestError,
  };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));

vi.mock("@prisma/client", () => ({
  Prisma: {
    TransactionIsolationLevel: { Serializable: "Serializable" },
    PrismaClientKnownRequestError: mocks.FakePrismaClientKnownRequestError,
  },
}));

import { withSerializableRetry } from "../../src/lib/prisma-retry";

const FakePrismaClientKnownRequestError = mocks.FakePrismaClientKnownRequestError;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("withSerializableRetry (#80 code review — lost-update fix)", () => {
  it("runs the callback inside a SERIALIZABLE transaction", async () => {
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn("fake-tx"),
    );
    const fn = vi.fn().mockResolvedValue("result");

    const result = await withSerializableRetry(fn);

    expect(result).toBe("result");
    expect(fn).toHaveBeenCalledWith("fake-tx");
    expect(mocks.transaction).toHaveBeenCalledWith(fn, {
      isolationLevel: "Serializable",
    });
  });

  it("retries once on a P2034 serialization conflict and succeeds", async () => {
    mocks.transaction
      .mockRejectedValueOnce(new FakePrismaClientKnownRequestError("P2034"))
      .mockImplementationOnce(async (fn: (tx: unknown) => unknown) => fn("tx"));
    const fn = vi.fn().mockResolvedValue("ok-second-try");

    const result = await withSerializableRetry(fn);

    expect(result).toBe("ok-second-try");
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
  });

  it("does not retry a non-conflict error", async () => {
    const otherError = new Error("something else entirely");
    mocks.transaction.mockRejectedValue(otherError);

    await expect(withSerializableRetry(vi.fn())).rejects.toThrow(
      "something else entirely",
    );
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });

  it("gives up after exhausting retries on repeated conflicts", async () => {
    mocks.transaction.mockRejectedValue(
      new FakePrismaClientKnownRequestError("P2034"),
    );

    await expect(withSerializableRetry(vi.fn())).rejects.toThrow();
    expect(mocks.transaction).toHaveBeenCalledTimes(3);
  });
});

describe("withSerializableRetry options (#972 round 10 review, HIGH finding)", () => {
  // `deleteEvent`'s cascade-delete transaction can exceed Prisma's 5000ms
  // default timeout for a populated event, making it permanently
  // undeletable. The fix threads an optional `{ timeout, maxWait }` through
  // to the real `prisma.$transaction` call. A real elapsed-time timeout
  // can't be exercised against a mocked `$transaction` (there's no actual
  // Postgres transaction here to time out) — these tests instead prove the
  // option is correctly threaded through, which is the mechanism the fix
  // relies on; see delete-event-attachment-cleanup.test.ts for the same
  // proof against the real `deleteEvent` call site.
  it("passes an explicit timeout through to prisma.$transaction when provided", async () => {
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn("fake-tx"),
    );
    const fn = vi.fn().mockResolvedValue("ok");

    await withSerializableRetry(fn, { timeout: 30_000 });

    expect(mocks.transaction).toHaveBeenCalledWith(fn, {
      isolationLevel: "Serializable",
      timeout: 30_000,
    });
  });

  it("passes an explicit maxWait through to prisma.$transaction when provided", async () => {
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn("fake-tx"),
    );
    const fn = vi.fn().mockResolvedValue("ok");

    await withSerializableRetry(fn, { timeout: 30_000, maxWait: 5_000 });

    expect(mocks.transaction).toHaveBeenCalledWith(fn, {
      isolationLevel: "Serializable",
      timeout: 30_000,
      maxWait: 5_000,
    });
  });

  it("omits timeout/maxWait entirely when no options are passed, so every existing caller keeps Prisma's own defaults", async () => {
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn("fake-tx"),
    );
    const fn = vi.fn().mockResolvedValue("ok");

    await withSerializableRetry(fn);

    const optionsArg = mocks.transaction.mock.calls[0][1] as Record<string, unknown>;
    expect(optionsArg).toEqual({ isolationLevel: "Serializable" });
    expect("timeout" in optionsArg).toBe(false);
    expect("maxWait" in optionsArg).toBe(false);
  });

  it("still retries on P2034 when an explicit timeout is also provided", async () => {
    mocks.transaction
      .mockRejectedValueOnce(new FakePrismaClientKnownRequestError("P2034"))
      .mockImplementationOnce(async (fn: (tx: unknown) => unknown) => fn("tx"));
    const fn = vi.fn().mockResolvedValue("ok-second-try");

    const result = await withSerializableRetry(fn, { timeout: 30_000 });

    expect(result).toBe("ok-second-try");
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.transaction).toHaveBeenNthCalledWith(1, fn, {
      isolationLevel: "Serializable",
      timeout: 30_000,
    });
    expect(mocks.transaction).toHaveBeenNthCalledWith(2, fn, {
      isolationLevel: "Serializable",
      timeout: 30_000,
    });
  });
});


describe("bounded backoff (#429)", () => {
  it.each([0, 13, 25, -1, 99, Number.NaN])("bounds injected jitter %s and invokes exactly three callbacks", async (jitter) => {
    const conflict = new FakePrismaClientKnownRequestError("P2034");
    const fn = vi.fn().mockRejectedValue(conflict);
    const sleep = vi.fn().mockResolvedValue(undefined);
    mocks.transaction.mockImplementation((run) => run("tx"));
    await expect(withSerializableRetry(fn, { sleep, jitter: () => jitter })).rejects.toBe(conflict);
    expect(fn).toHaveBeenCalledTimes(3);
    const bounded = Number.isFinite(jitter) ? Math.max(0, Math.min(25, jitter)) : 0;
    expect(sleep.mock.calls).toEqual([[25 + bounded], [50 + bounded]]);
  });

  it("commits a retried result before running one outside effect", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const effect = vi.fn();
    const fn = vi.fn().mockRejectedValueOnce(new FakePrismaClientKnownRequestError("P2034")).mockResolvedValue("committed");
    mocks.transaction.mockImplementation((run) => run("tx"));
    const result = await withSerializableRetry(fn, { sleep, jitter: () => 7 });
    effect(result);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(effect.mock.calls).toEqual([["committed"]]);
    expect(sleep.mock.calls).toEqual([[32]]);
  });

  it.each([new FakePrismaClientKnownRequestError("P2002"), new Error("private database detail"), { code: "P2034" }])("does not retry a non-Prisma-conflict callback", async (error) => {
    const fn = vi.fn().mockRejectedValue(error);
    const sleep = vi.fn();
    mocks.transaction.mockImplementation((run) => run("tx"));
    await expect(withSerializableRetry(fn, { sleep })).rejects.toBe(error);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
