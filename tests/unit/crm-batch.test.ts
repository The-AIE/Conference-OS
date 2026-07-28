/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {},
}));

import {
  chunkForCrmBatch,
  createRequestThrottle,
  minIntervalMsForRateLimit,
  planThrottledBatches,
  MONDAY_BATCH_LIMITS,
  TWENTY_BATCH_LIMITS,
  TWENTY_MAX_BATCH_SIZE,
  TWENTY_MAX_REQUESTS_PER_MINUTE,
} from "@/lib/crm/batch";
import { pushPayloadsThrottled } from "@/lib/crm/sync";
import type { CrmAdapter, CrmRecordPayload } from "@/lib/crm/adapter";

describe("CRM batch / throttle pure helpers (#881)", () => {
  it("documents Twenty published limits", () => {
    expect(TWENTY_MAX_REQUESTS_PER_MINUTE).toBe(100);
    expect(TWENTY_MAX_BATCH_SIZE).toBe(60);
    expect(TWENTY_BATCH_LIMITS).toEqual({
      maxRequestsPerMinute: 100,
      maxRecordsPerBatch: 60,
    });
    // Monday stays single-record / unthrottled at the adapter contract.
    expect(MONDAY_BATCH_LIMITS.maxRecordsPerBatch).toBe(1);
    expect(MONDAY_BATCH_LIMITS.maxRequestsPerMinute).toBeNull();
  });

  it("chunkForCrmBatch splits evenly and clamps invalid sizes", () => {
    expect(chunkForCrmBatch([], 60)).toEqual([]);
    expect(chunkForCrmBatch([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    expect(chunkForCrmBatch([1, 2, 3, 4, 5], 60)).toEqual([[1, 2, 3, 4, 5]]);
    expect(chunkForCrmBatch([1, 2, 3], 0)).toEqual([[1], [2], [3]]);
    expect(chunkForCrmBatch([1, 2, 3], -5)).toEqual([[1], [2], [3]]);
  });

  it("minIntervalMsForRateLimit spaces 100 req/min at 600ms", () => {
    expect(minIntervalMsForRateLimit(100)).toBe(600);
    expect(minIntervalMsForRateLimit(60)).toBe(1000);
    expect(minIntervalMsForRateLimit(null)).toBe(0);
    expect(minIntervalMsForRateLimit(0)).toBe(0);
    expect(minIntervalMsForRateLimit(undefined)).toBe(0);
  });

  it("planThrottledBatches plans 5000 records under Twenty limits without >100/min", () => {
    const plan = planThrottledBatches(5000, TWENTY_BATCH_LIMITS);
    expect(plan.totalRecords).toBe(5000);
    expect(plan.batchCount).toBe(Math.ceil(5000 / 60)); // 84
    expect(plan.batchSizes).toHaveLength(84);
    expect(plan.batchSizes[0]).toBe(60);
    expect(plan.batchSizes[83]).toBe(5000 - 60 * 83); // 20
    expect(plan.batchSizes.reduce((a, b) => a + b, 0)).toBe(5000);
    expect(plan.minIntervalMs).toBe(600);
    // 84 requests at 100/min need ~ (84-1)*600 ms of pure pacing
    expect(plan.estimatedMinDurationMs).toBe(83 * 600);
    // Long-run rate with even spacing: 60_000 / minIntervalMs = 100 req/min.
    // Finite windows of N requests over (N-1) gaps slightly over-count; the
    // throttle still never fires two requests closer than minIntervalMs.
    expect(60_000 / plan.minIntervalMs).toBe(100);
  });

  it("createRequestThrottle sleeps between turns when under budget", async () => {
    let now = 1_000_000;
    const sleeps: number[] = [];
    const throttle = createRequestThrottle({
      maxRequestsPerMinute: 100,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    expect(throttle.minIntervalMs).toBe(600);

    await throttle.waitTurn(); // first free
    expect(sleeps).toEqual([]);

    now += 100; // only 100ms elapsed
    await throttle.waitTurn();
    expect(sleeps).toEqual([500]); // 600 - 100

    now += 600; // full interval already elapsed
    await throttle.waitTurn();
    expect(sleeps).toEqual([500]); // no extra sleep
  });

  it("createRequestThrottle is a no-op when rate limit is null", async () => {
    const sleep = vi.fn(async () => {});
    const throttle = createRequestThrottle({
      maxRequestsPerMinute: null,
      sleep,
    });
    await throttle.waitTurn();
    await throttle.waitTurn();
    expect(sleep).not.toHaveBeenCalled();
    expect(throttle.minIntervalMs).toBe(0);
  });
});

describe("pushPayloadsThrottled", () => {
  function makePayload(i: number): CrmRecordPayload {
    return {
      eventId: "evt",
      recordType: "registration",
      recordId: `r${i}`,
      name: `Person ${i}`,
      email: `p${i}@example.com`,
      boardId: "people",
    };
  }

  it("chunks via pushBatch and paces under Twenty limits", async () => {
    const pushBatch = vi.fn(async (records: CrmRecordPayload[]) =>
      records.map((r) => ({ success: true as const, crmRecordId: `id-${r.recordId}` })),
    );
    const push = vi.fn();
    const adapter: CrmAdapter = {
      provider: "twenty",
      batchLimits: { ...TWENTY_BATCH_LIMITS },
      isConfigured: () => true,
      push: push as CrmAdapter["push"],
      pushBatch,
      pull: async () => ({ success: true, records: [] }),
      testConnection: async () => ({ ok: true }),
    };

    const sleeps: number[] = [];
    let now = 0;
    const records = Array.from({ length: 125 }, (_, i) => makePayload(i));
    const results = await pushPayloadsThrottled(adapter, records, {
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    // 125 records / 60 = 3 batches
    expect(pushBatch).toHaveBeenCalledTimes(3);
    expect(pushBatch.mock.calls[0]![0]).toHaveLength(60);
    expect(pushBatch.mock.calls[1]![0]).toHaveLength(60);
    expect(pushBatch.mock.calls[2]![0]).toHaveLength(5);
    expect(push).not.toHaveBeenCalled();
    expect(results).toHaveLength(125);
    expect(results.every((r) => r.success)).toBe(true);
    // Two gaps between three batch HTTP calls → two sleeps of 600ms when
    // now does not advance except via sleep.
    expect(sleeps.length).toBe(2);
    expect(sleeps.every((ms) => ms === 600)).toBe(true);
  });

  it("falls back to sequential push when pushBatch is absent (Monday-like)", async () => {
    const push = vi.fn(async (record: CrmRecordPayload) => ({
      success: true as const,
      crmRecordId: `m-${record.recordId}`,
    }));
    const adapter: CrmAdapter = {
      provider: "monday",
      batchLimits: { ...MONDAY_BATCH_LIMITS },
      isConfigured: () => true,
      push,
      pull: async () => ({ success: true, records: [] }),
      testConnection: async () => ({ ok: true }),
    };

    const sleep = vi.fn(async () => {});
    const results = await pushPayloadsThrottled(
      adapter,
      [makePayload(1), makePayload(2)],
      { sleep },
    );
    expect(push).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(2);
    // Monday has null rate limit → no sleep
    expect(sleep).not.toHaveBeenCalled();
  });
});
