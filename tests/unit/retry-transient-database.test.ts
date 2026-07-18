/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it, vi } from "vitest";
import {
  isTransientDatabaseConnectionFailure,
  retryTransientDatabaseOperation,
} from "../../scripts/retry-transient-database.mjs";

function commandError(stderr: string) {
  return Object.assign(new Error("Command failed"), {
    result: { stdout: "", stderr },
  });
}

describe("transient database retry", () => {
  it("recognizes Prisma P1001 connection failures", () => {
    expect(
      isTransientDatabaseConnectionFailure(
        commandError("Error: P1001\nCan't reach database server")
      )
    ).toBe(true);
    expect(
      isTransientDatabaseConnectionFailure(
        commandError("Error: P3005\nThe database schema is not empty")
      )
    ).toBe(false);
  });

  it("returns immediately when the operation succeeds", async () => {
    const operation = vi.fn().mockResolvedValue("schema diff");
    const wait = vi.fn();

    await expect(
      retryTransientDatabaseOperation(operation, { wait })
    ).resolves.toBe("schema diff");
    expect(operation).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it("retries connection failures with bounded backoff", async () => {
    const operation = vi
      .fn()
      .mockRejectedValueOnce(commandError("Error: P1001"))
      .mockRejectedValueOnce(commandError("Error: P1001"))
      .mockResolvedValue("schema diff");
    const wait = vi.fn().mockResolvedValue(undefined);
    const onRetry = vi.fn();

    await expect(
      retryTransientDatabaseOperation(operation, {
        delaysMs: [10, 20, 40],
        wait,
        onRetry,
      })
    ).resolves.toBe("schema diff");

    expect(operation).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenNthCalledWith(1, 10);
    expect(wait).toHaveBeenNthCalledWith(2, 20);
    expect(onRetry).toHaveBeenNthCalledWith(1, {
      attempt: 1,
      nextAttempt: 2,
      maxAttempts: 4,
      delayMs: 10,
    });
  });

  it("fails immediately for non-connection errors", async () => {
    const error = commandError("Error: P3005");
    const operation = vi.fn().mockRejectedValue(error);
    const wait = vi.fn();

    await expect(
      retryTransientDatabaseOperation(operation, { wait })
    ).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it("fails closed after the bounded connection retries are exhausted", async () => {
    const error = commandError("Error: P1001");
    const operation = vi.fn().mockRejectedValue(error);
    const wait = vi.fn().mockResolvedValue(undefined);

    await expect(
      retryTransientDatabaseOperation(operation, {
        delaysMs: [10, 20],
        wait,
      })
    ).rejects.toBe(error);
    expect(operation).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
  });
});
