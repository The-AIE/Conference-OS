/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, expectTypeOf, it, vi } from "vitest";
import type { DataSubjectRequest, Prisma } from "@prisma/client";
import { claimSubjectLedger } from "@/lib/data-subject-rights/alias";
import { readErasureRows } from "@/lib/data-subject-rights/erasure-adapters";

type LedgerClient = Parameters<typeof claimSubjectLedger>[0];
type LedgerResult = Awaited<ReturnType<LedgerClient["dataSubjectRequest"]["findMany"]>>;
type ErasureClient = Parameters<typeof readErasureRows>[0];
type ErasureResult = Awaited<ReturnType<ErasureClient["dataSubjectRequest"]["findMany"]>>;

it("accepts generated ledger rows and transaction delegates without broadening their result types", () => {
  expectTypeOf<DataSubjectRequest[]>().toExtend<LedgerResult>();
  expectTypeOf<Prisma.TransactionClient>().toExtend<LedgerClient>();
  expectTypeOf<Prisma.TransactionClient>().toExtend<ErasureClient>();
  expectTypeOf<null>().not.toExtend<LedgerResult>();
  expectTypeOf<null>().not.toExtend<ErasureResult>();
  expectTypeOf<{ id: number; subjectEmail: string; type: string; status: string }[]>().not.toExtend<LedgerResult>();
  expectTypeOf<{ id: string; subjectEmail: null; type: string; status: string }[]>().not.toExtend<LedgerResult>();
  expectTypeOf<{ subjectEmail: string }[]>().not.toExtend<ErasureResult>();
});

it("propagates a typed ledger read failure before any rewrite", async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  try {
    const failure = new Error("Synthetic read failure");
    const findMany = vi.fn<LedgerClient["dataSubjectRequest"]["findMany"]>().mockRejectedValue(failure);
    const update = vi.fn<NonNullable<LedgerClient["dataSubjectRequest"]["update"]>>();
    await expect(claimSubjectLedger({ dataSubjectRequest: { findMany, update } }, "contract@example.test")).rejects.toBe(failure);
    expect(update).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});
