/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { safeAuditWrite } from "@/lib/services/audited-write";
import { isPrismaSerializationConflict } from "@/lib/prisma-retry";
import { logError } from "@/lib/logger";
vi.mock("@/lib/db", () => ({ prisma: {} }));
afterEach(() => vi.restoreAllMocks());

it.each([
  [new Error("subject-private-sentinel"), false, false],
  [new Prisma.PrismaClientKnownRequestError("subject-private-sentinel", { code: "P2034", clientVersion: "test", meta: { private: "subject-private-sentinel" } }), true, true],
  [Object.assign(new Error("subject-private-sentinel"), { cause: { code: "40001", message: "subject-private-sentinel" } }), false, true],
  [new Error("could not serialize access: subject-private-sentinel"), false, true],
])("preserves retry classification while removing raw error message, stack, cause and metadata (%j)", async (failure, prismaRetry, driverRetry) => {
  const sink = vi.spyOn(console, "error").mockImplementation(() => {});
  const safe = await safeAuditWrite(() => Promise.reject(failure)).catch(error => error);
  expect(safe.message).toBe("Audit write failed");
  expect(isPrismaSerializationConflict(safe)).toBe(prismaRetry);
  expect(isPrismaSerializationConflict(safe, "driver")).toBe(driverRetry);
  expect(safe).not.toBe(failure);
  logError("Audit write failed", safe);
  expect(sink).toHaveBeenCalledTimes(1);
  const entry = JSON.parse(sink.mock.calls[0][0]);
  expect(entry.err.message).toBe("Audit write failed");
  expect(entry.err.stack).toContain("Audit write failed");
  expect(JSON.stringify(sink.mock.calls)).not.toContain("subject-private-sentinel");
  expect(JSON.stringify(safe)).not.toContain("subject-private-sentinel");
});
