/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { createArrivalBarrier } from "../helpers/postgres-harness";
import { privateProof, safeProofError, runProofWorkers, withPrivateProofLogs, assertSerializationRetry, assertUsageLimit } from "../helpers/transaction-proof";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("allows delayed arrival beyond three seconds and counts each worker once", async () => {
  vi.useFakeTimers();
  const gate = createArrivalBarrier(2);
  const first = gate.createWaiter(), second = gate.createWaiter();
  let released = false;
  const waiting = first().then(() => { released = true; });
  void first();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(released).toBe(false);
  await second(); await waiting;
  expect(released).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  await first();
  gate.close();
});

it("times out at the shared ten-second proof deadline and aborts later arrivals", async () => {
  vi.useFakeTimers();
  const gate = createArrivalBarrier(2);
  const waiting = expect(gate.createWaiter()()).rejects.toThrow("timed out after 10000ms");
  await vi.advanceTimersByTimeAsync(10_000); await waiting;
  await expect(gate.createWaiter()()).rejects.toThrow("timed out after 10000ms");
  expect(vi.getTimerCount()).toBe(0);
});

it("aborts a waiting worker immediately when another worker fails before arrival", async () => {
  vi.useFakeTimers();
  const error = new TypeError("synthetic worker failure");
  const results = await runProofWorkers([
    async wait => { await wait(); return 1; },
    async () => { throw error; },
  ]);
  expect(results).toEqual([{ status: "rejected", reason: error }, { status: "rejected", reason: error }]);
  expect(vi.getTimerCount()).toBe(0);
});

it("retains safe assertion counts, type, and source location in a sanitized cause", async () => {
  const failure = await privateProof(async () => { expect(2).toBe(3); })().catch(error => error);
  expect(failure.cause).toMatchObject({ name: "AssertionError", actual: 2, expected: 3 });
  expect(failure.message).toContain("transaction-proof.test.ts:");
  expect(failure.cause).not.toHaveProperty("stack");
});

it("fails closed for arbitrary names, codes, subjects, payloads and accessors", async () => {
  const unsafe = { name: "private-subject", code: "private-provider-value", message: "private-payload", actual: { email: "private" }, expected: "private-value", stack: "private-stack" };
  const failure = await privateProof(async () => { throw unsafe; })().catch(error => error);
  expect(JSON.stringify(failure.cause)).not.toContain("private");
  expect(failure.cause).toEqual({ name: "[redacted]", code: "[redacted]", actual: "[redacted]", expected: "[redacted]" });
  expect(safeProofError(new Proxy({}, { getOwnPropertyDescriptor() { throw unsafe; } }))).toEqual({ name: "[redacted]", code: "[redacted]" });
});

it("identifies the losing operation's safe wrong error without exposing its message", () => {
  const wrong = Object.assign(new TypeError("private-provider-value"), { code: "P2002" });
  expect(() => assertUsageLimit(wrong)).toThrow(/TypeError/);
  expect(() => assertUsageLimit(wrong)).toThrow(/P2002/);
  expect(() => assertUsageLimit(wrong)).not.toThrow(/private-provider-value/);
});

it("rejects retry proofs with attempts but no conflict, and conflict without retry", () => {
  expect(() => assertSerializationRetry([{ attempts: 2, conflicts: 0 }, { attempts: 1, conflicts: 0 }])).toThrow();
  expect(() => assertSerializationRetry([{ attempts: 1, conflicts: 1 }, { attempts: 1, conflicts: 0 }])).toThrow();
  expect(() => assertSerializationRetry([{ attempts: 2, conflicts: 1 }, { attempts: 1, conflicts: 0 }])).not.toThrow();
});

it.each([false, true])("restores warn/error visibility after a private proof; failure=%s", async fails => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const beforeWarn = console.warn, beforeError = console.error;
  await withPrivateProofLogs(async () => {
    console.warn("private-provider-value"); console.error("private-provider-value");
    if (fails) throw new Error("synthetic");
  })().catch(() => undefined);
  expect(console.warn).toBe(beforeWarn); expect(console.error).toBe(beforeError);
  expect(warn).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
  console.warn("visible"); console.error("visible");
  expect(warn).toHaveBeenCalledWith("visible"); expect(error).toHaveBeenCalledWith("visible");
});

it("preserves numeric retry arrays and sanitized losing-error values through the outer proof", async () => {
  const counts = await privateProof(async () => { expect([1, 1]).toEqual([1, 2]); })().catch(error => error);
  expect(counts.cause).toMatchObject({ actual: [1, 1], expected: [1, 2] });
  const wrong = await privateProof(async () => { assertUsageLimit(Object.assign(new TypeError("private-payload"), { code: "P2002" })); })().catch(error => error);
  expect(wrong.cause).toMatchObject({ actual: { name: "TypeError", code: "P2002" }, expected: { name: "DiscountNotUsableError", code: "USAGE_LIMIT" } });
  expect(wrong.message).not.toContain("private-payload");
});

it("abort remains effective after release and close cancels the deadline", async () => {
  vi.useFakeTimers();
  const gate = createArrivalBarrier(1), wait = gate.createWaiter();
  await wait();
  const error = new Error("synthetic abort");
  gate.abort(error);
  await expect(wait()).rejects.toBe(error);
  await expect(gate.aborted).rejects.toBe(error);
  const closed = createArrivalBarrier(2);
  closed.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("retains P2028 and a definition location when a production stack has no test frame", async () => {
  const error = Object.assign(new Error("private database content"), { code: "P2028", stack: "at production.ts:1:1" });
  const failure = await privateProof(async () => { throw error; })().catch(error => error);
  expect(failure.cause).toMatchObject({ name: "Error", code: "P2028" });
  expect(failure.message).toContain("transaction-proof.test.ts:");
  expect(failure.message).not.toContain("private database content");
});

it("identifies timer failures without copying the original error message", async () => {
  vi.useFakeTimers();
  const gate = createArrivalBarrier(2);
  const result = privateProof(async () => { await gate.createWaiter()(); })().catch(error => error);
  await vi.advanceTimersByTimeAsync(10_000);
  const failure = await result;
  expect(failure.cause).toMatchObject({ name: "Error", code: "PROOF_BARRIER_TIMEOUT" });
  expect(failure.message).toContain("transaction-proof.test.ts:");
  expect(failure.message).not.toContain("waiting for");
});
