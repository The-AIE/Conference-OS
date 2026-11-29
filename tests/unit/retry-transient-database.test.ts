/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it, vi } from "vitest";
import {
  isTransientDatabaseConnectionFailure,
  isTransientDatabaseFailure,
  isTransientMigrateAdvisoryLockFailure,
  MIGRATE_DEPLOY_RETRY_DELAYS_MS,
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
    expect(
      isTransientDatabaseConnectionFailure(
        Object.assign(new Error("Can't reach database server"), { code: "P1001" })
      )
    ).toBe(true);
  });

  it("recognizes Prisma P1002 migrate advisory lock timeouts", () => {
    const lockError = commandError(
      "Error: P1002\nThe database server was reached but timed out.\n" +
        "Context: Timed out trying to acquire a postgres advisory lock " +
        "(SELECT pg_advisory_lock(72707369)). Timeout: 10000ms."
    );
    expect(isTransientMigrateAdvisoryLockFailure(lockError)).toBe(true);
    expect(isTransientDatabaseFailure(lockError)).toBe(true);
    expect(isTransientDatabaseConnectionFailure(lockError)).toBe(false);
    expect(
      isTransientMigrateAdvisoryLockFailure(
        commandError("Error: P3005\nThe database schema is not empty")
      )
    ).toBe(false);
  });

  it("exposes longer default delays for migrate deploy lock retries", () => {
    expect(MIGRATE_DEPLOY_RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(3);
    expect(MIGRATE_DEPLOY_RETRY_DELAYS_MS[0]).toBeGreaterThanOrEqual(5_000);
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
      error: expect.any(Error),
    });
  });

  it("retries P1002 advisory lock timeouts with migrate delays", async () => {
    const lockError = commandError(
      "Error: P1002\nTimed out trying to acquire a postgres advisory lock"
    );
    const operation = vi
      .fn()
      .mockRejectedValueOnce(lockError)
      .mockResolvedValue({ code: 0, stdout: "migrations applied", stderr: "" });
    const wait = vi.fn().mockResolvedValue(undefined);
    const onRetry = vi.fn();

    await expect(
      retryTransientDatabaseOperation(operation, {
        delaysMs: MIGRATE_DEPLOY_RETRY_DELAYS_MS,
        wait,
        onRetry,
      })
    ).resolves.toEqual({
      code: 0,
      stdout: "migrations applied",
      stderr: "",
    });

    expect(operation).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(MIGRATE_DEPLOY_RETRY_DELAYS_MS[0]);
    expect(onRetry).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        nextAttempt: 2,
        delayMs: MIGRATE_DEPLOY_RETRY_DELAYS_MS[0],
        error: lockError,
      })
    );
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

  it("fails closed after P1002 retries are exhausted", async () => {
    const error = commandError("Error: P1002\nadvisory lock");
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
