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
