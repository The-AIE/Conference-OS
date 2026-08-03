/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
