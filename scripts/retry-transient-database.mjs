/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

const defaultDelaysMs = [1_000, 2_000, 4_000];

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

export function isTransientDatabaseConnectionFailure(error) {
  return /(?:^|\s)P1001(?:\s|$)/.test(commandOutput(error));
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
  } = {}
) {
  const maxAttempts = delaysMs.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const finalAttempt = attempt === maxAttempts;
      if (!isTransientDatabaseConnectionFailure(error) || finalAttempt) {
        throw error;
      }

      const delayMs = delaysMs[attempt - 1];
      onRetry({
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts,
        delayMs,
      });
      await wait(delayMs);
    }
  }

  throw new Error("Transient database retry loop ended unexpectedly.");
}
