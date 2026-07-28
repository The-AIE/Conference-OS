/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure CRM batching / throttle helpers shared by adapters and bulk sync.
 *
 * Twenty CRM: 100 requests/minute, max 60 records per batch call.
 * Monday.com: sequential GraphQL create_item (no native batch); leave
 * maxRecordsPerBatch at 1 so bulk paths fall back to single push.
 *
 * These helpers are side-effect free so unit tests can pin scheduling math
 * without mocking clocks or network.
 */

/** Provider rate/batch contract exposed on CrmAdapter. */
export interface CrmBatchLimits {
  /**
   * Max outbound HTTP requests per rolling minute.
   * `null` = no throttle (caller may still pace for UX).
   */
  maxRequestsPerMinute: number | null;
  /**
   * Max records accepted in one batch API call.
   * `1` means single-record only (no batch endpoint).
   */
  maxRecordsPerBatch: number;
}

/** Twenty published limits (docs.twenty.com developers/extend/api). */
export const TWENTY_MAX_REQUESTS_PER_MINUTE = 100;
export const TWENTY_MAX_BATCH_SIZE = 60;

export const TWENTY_BATCH_LIMITS: Readonly<CrmBatchLimits> = {
  maxRequestsPerMinute: TWENTY_MAX_REQUESTS_PER_MINUTE,
  maxRecordsPerBatch: TWENTY_MAX_BATCH_SIZE,
};

/** Monday has no multi-record batch create; sequential push only. */
export const MONDAY_BATCH_LIMITS: Readonly<CrmBatchLimits> = {
  maxRequestsPerMinute: null,
  maxRecordsPerBatch: 1,
};

/**
 * Split items into contiguous batches of at most `maxBatchSize`.
 * Empty input → empty array. Invalid size is clamped to ≥ 1.
 */
export function chunkForCrmBatch<T>(
  items: readonly T[],
  maxBatchSize: number,
): T[][] {
  const size = Math.max(1, Math.floor(maxBatchSize) || 1);
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Minimum delay between successive HTTP requests to stay under a
 * requests-per-minute budget (evenly spaced).
 *
 * Examples:
 * - 100 req/min → 600 ms
 * - 60 req/min → 1000 ms
 * - null / ≤0 → 0 (no pacing)
 */
export function minIntervalMsForRateLimit(
  maxRequestsPerMinute: number | null | undefined,
): number {
  if (
    maxRequestsPerMinute === null ||
    maxRequestsPerMinute === undefined ||
    !Number.isFinite(maxRequestsPerMinute) ||
    maxRequestsPerMinute <= 0
  ) {
    return 0;
  }
  return Math.ceil(60_000 / maxRequestsPerMinute);
}

export interface ThrottledBatchPlan {
  totalRecords: number;
  batchCount: number;
  /** Records in each batch (last may be smaller). */
  batchSizes: number[];
  /** Delay to insert between HTTP calls (ms). */
  minIntervalMs: number;
  /**
   * Lower-bound wall time for the HTTP calls alone if each request is
   * instantaneous and we only wait the throttle gap between them.
   * (batchCount - 1) * minIntervalMs
   */
  estimatedMinDurationMs: number;
}

/**
 * Plan batch sizes and throttle spacing for a bulk export.
 * Pure; does not sleep or I/O.
 */
export function planThrottledBatches(
  totalRecords: number,
  limits: CrmBatchLimits,
): ThrottledBatchPlan {
  const total = Math.max(0, Math.floor(totalRecords) || 0);
  const maxBatch = Math.max(1, Math.floor(limits.maxRecordsPerBatch) || 1);
  const minIntervalMs = minIntervalMsForRateLimit(limits.maxRequestsPerMinute);

  if (total === 0) {
    return {
      totalRecords: 0,
      batchCount: 0,
      batchSizes: [],
      minIntervalMs,
      estimatedMinDurationMs: 0,
    };
  }

  const batchCount = Math.ceil(total / maxBatch);
  const batchSizes: number[] = [];
  let remaining = total;
  for (let i = 0; i < batchCount; i += 1) {
    const n = Math.min(maxBatch, remaining);
    batchSizes.push(n);
    remaining -= n;
  }

  return {
    totalRecords: total,
    batchCount,
    batchSizes,
    minIntervalMs,
    estimatedMinDurationMs:
      batchCount <= 1 ? 0 : (batchCount - 1) * minIntervalMs,
  };
}

/**
 * Stateful request-pacing helper for bulk export loops.
 * Call `waitTurn()` before each outbound HTTP request; first call is free.
 *
 * Injectable `now` / `sleep` keep unit tests deterministic.
 */
export function createRequestThrottle(options: {
  maxRequestsPerMinute: number | null | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): {
  minIntervalMs: number;
  waitTurn: () => Promise<void>;
} {
  const minIntervalMs = minIntervalMsForRateLimit(options.maxRequestsPerMinute);
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ??
    ((ms: number) =>
      ms <= 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            setTimeout(resolve, ms);
          }));

  let lastRequestAt: number | null = null;

  return {
    minIntervalMs,
    async waitTurn() {
      if (minIntervalMs <= 0) {
        lastRequestAt = now();
        return;
      }
      const t = now();
      if (lastRequestAt !== null) {
        const elapsed = t - lastRequestAt;
        const wait = minIntervalMs - elapsed;
        if (wait > 0) {
          await sleep(wait);
        }
      }
      lastRequestAt = now();
    },
  };
}
