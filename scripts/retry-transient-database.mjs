/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** Default backoff between connection (P1001) retries. */
const defaultDelaysMs = [1_000, 2_000, 4_000];

/**
 * Longer backoff for migrate deploy advisory-lock contention (P1002).
 * Prisma's lock wait is a fixed 10s and is not configurable; overlapping
 * preview builds must release and retry after the holder finishes.
 * See issue #678 and https://pris.ly/d/migrate-advisory-locking
 */
export const MIGRATE_DEPLOY_RETRY_DELAYS_MS = [5_000, 15_000, 30_000];

function commandOutput(error) {
  if (typeof error !== "object" || error === null || !("result" in error)) {
    return "";
  }

  const result = error.result;
  if (typeof result !== "object" || result === null) {
    return "";
  }

  const stdout = "stdout" in result ? String(result.stdout) : "";
  const stderr = "stderr" in result ? String(result.stderr) : "";
  return `${stdout}\n${stderr}`;
}

/**
 * True when Prisma failed for a transient connection error (P1001).
 */
export function isTransientDatabaseConnectionFailure(error) {
  return /(?:^|\s)P1001(?:\s|$)/.test(commandOutput(error));
}

/**
 * True when Prisma failed waiting on the migrate advisory lock (P1002).
 * Concurrent preview builds sharing nonprod hit this; retry is the fix.
 */
export function isTransientMigrateAdvisoryLockFailure(error) {
  const output = commandOutput(error);
  return (
    /(?:^|\s)P1002(?:\s|$)/.test(output) ||
    /timed out trying to acquire a postgres advisory lock/i.test(output)
  );
}

/**
 * Transient failures safe to retry: unreachable DB or migrate lock timeout.
 */
export function isTransientDatabaseFailure(error) {
  return (
    isTransientDatabaseConnectionFailure(error) ||
    isTransientMigrateAdvisoryLockFailure(error)
  );
}

export async function retryTransientDatabaseOperation(
  operation,
  {
    delaysMs = defaultDelaysMs,
    wait = (delayMs) =>
      new Promise((resolve) => {
        setTimeout(resolve, delayMs);
      }),
    onRetry = () => {},
    isRetryable = isTransientDatabaseFailure,
  } = {}
) {
  const maxAttempts = delaysMs.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const finalAttempt = attempt === maxAttempts;
      if (!isRetryable(error) || finalAttempt) {
        throw error;
      }

      const delayMs = delaysMs[attempt - 1];
      onRetry({
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
        error,
      });
      await wait(delayMs);
    }
  }

  throw new Error("Transient database retry loop ended unexpectedly.");
}
