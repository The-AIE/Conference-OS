/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { expect, it } from "vitest";
import { proofCase } from "../integration/data-subject-erasure-fixture";

it("proof failures discard assertion values and causes before reaching the reporter", async () => {
  const failure = await proofCase(async () => {
    assert.equal("synthetic-subject@example.invalid", "different@example.invalid");
  })().catch(error => error as Error);
  expect(failure).toBeInstanceOf(Error);
  assert.ok(failure instanceof Error);
  expect(failure.message).toBe("Proof case failed");
  expect(failure).not.toHaveProperty("actual");
  expect(failure).not.toHaveProperty("expected");
  expect(failure).not.toHaveProperty("cause");
  expect(failure.stack).not.toContain("@example.invalid");
});

it("proof failures preserve only numeric source coordinates from a database error", async () => {
  const failure = await proofCase(async () => {
    const error = new Error("synthetic-subject@example.invalid");
    error.stack = "private details\n at tests/integration/data-subject-concurrency.integration.ts:123:45";
    throw error;
  })().catch(error => error as Error);
  assert.ok(failure instanceof Error);
  expect(failure.message).toBe("Proof case failed at line 123:45");
  expect(failure.stack).not.toContain("private details");
  expect(failure.stack).not.toContain("@example.invalid");
});
