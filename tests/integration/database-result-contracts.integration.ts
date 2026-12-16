/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { privateProof } from "../helpers/transaction-proof";
import { claimSubjectLedger, rewriteDiscoveredLedger, subjectLedgerKey } from "@/lib/data-subject-rights/alias";
import { readErasureRows } from "@/lib/data-subject-rights/erasure-adapters";
import type { DataSubjectRequest, Prisma } from "@prisma/client";

describeWithPostgres("generated database result contracts (#433)", getDb => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads empty and populated ledgers and preserves unrelated and active evidence", privateProof(async () => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const db = getDb().client, fresh = getDb().newClient();
    const email = "ledger-contract@example.test";
    expect(await claimSubjectLedger(db, email)).toEqual([]);
    const legacy = await db.dataSubjectRequest.create({ data: {
      subjectEmail: email.toUpperCase(), type: "EXPORT", status: "FAILED", notes: "Synthetic private note",
    } });
    const active = await db.dataSubjectRequest.create({ data: { subjectEmail: email, type: "ERASURE", status: "PROCESSING" } });
    const unrelated = await db.dataSubjectRequest.create({ data: { subjectEmail: "other-contract@example.test", type: "EXPORT" } });
    const actual = await claimSubjectLedger(db, email);
    const rewritten: DataSubjectRequest = { ...legacy, subjectEmail: subjectLedgerKey(email),
      notes: "Historical request evidence retained; personal details removed.", resultUrl: null, requestedByClerkId: "unknown" };
    expect(actual.sort((a, b) => a.id.localeCompare(b.id))).toEqual([rewritten, active].sort((a, b) => a.id.localeCompare(b.id)));
    expect(await fresh.dataSubjectRequest.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(rewritten);
    expect(await fresh.dataSubjectRequest.findUniqueOrThrow({ where: { id: active.id } })).toEqual(active);
    expect(await fresh.dataSubjectRequest.findUniqueOrThrow({ where: { id: unrelated.id } })).toEqual(unrelated);
  }));

  it("retries a real compare-and-swap conflict without restoring stale progress", privateProof(async () => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const db = getDb().client, peer = getDb().newClient(), fresh = getDb().newClient();
    const email = "ledger-race@example.test", updatedAt = new Date("2026-01-02T00:00:00Z");
    const row = await db.dataSubjectRequest.create({ data: { subjectEmail: email, type: "EXPORT", status: "FAILED", updatedAt: new Date("2026-01-01T00:00:00Z") } });
    let reads = 0;
    const conflicts: string[] = [];
    // Intercept only the read boundary; every result and write comes from Prisma.
    const client = { dataSubjectRequest: {
      findMany: async (args: Prisma.DataSubjectRequestFindManyArgs) => {
        const rows = await db.dataSubjectRequest.findMany(args);
        if (++reads === 1) await peer.dataSubjectRequest.update({ where: { id: row.id }, data: { updatedAt, notes: "Concurrent progress" } });
        return rows;
      },
      update: async (args: Prisma.DataSubjectRequestUpdateArgs) => {
        try { return await db.dataSubjectRequest.update(args); }
        catch (error) { conflicts.push((error as { code: string }).code); throw error; }
      },
    } } satisfies Parameters<typeof rewriteDiscoveredLedger>[0];
    await rewriteDiscoveredLedger(client, email, [row.id]);
    expect(conflicts).toEqual(["P2025"]);
    expect(reads).toBe(2);
    expect(await fresh.dataSubjectRequest.findUniqueOrThrow({ where: { id: row.id } })).toEqual({
      ...row, updatedAt, subjectEmail: subjectLedgerKey(email), requestedByClerkId: "unknown",
      notes: "Historical request evidence retained; personal details removed.",
    });
  }));

  it("uses transaction delegates and rolls back ledger rewrites and erasure reads together", privateProof(async () => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const db = getDb().client, fresh = getDb().newClient(), email = "ledger-rollback@example.test";
    const row = await db.dataSubjectRequest.create({ data: { subjectEmail: email, type: "EXPORT", status: "FAILED" } });
    const abort = new Error("Synthetic rollback");
    await expect(db.$transaction(async tx => {
      await rewriteDiscoveredLedger(tx, email, [row.id]);
      expect(await readErasureRows(tx, "DataSubjectRequest", [row.id])).toEqual([{
        ...row, subjectEmail: subjectLedgerKey(email), requestedByClerkId: "unknown",
        notes: "Historical request evidence retained; personal details removed.",
      }]);
      throw abort;
    })).rejects.toBe(abort);
    expect(await fresh.dataSubjectRequest.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  }));

  it("returns scalar rows and included relations from concrete erasure delegates", privateProof(async () => {
    const db = getDb().client;
    const event = await db.event.create({ data: { name: "Result contract", slug: "result-contract", startDate: new Date(), endDate: new Date() } });
    const profile = await db.volunteerProfile.create({ data: { eventId: event.id, email: "profile-contract@example.test", emailNormalized: "profile-contract@example.test", name: "Synthetic Person" } });
    expect(await readErasureRows(db, "VolunteerProfile", [profile.id])).toEqual([{ ...profile, waiverAcceptances: [] }]);
    expect(await readErasureRows(db, "DataSubjectRequest", ["missing-contract"])).toEqual([]);
    expect(await readErasureRows(db, "VolunteerProfile", [])).toEqual([]);
  }));
}, { runChild: createSetsidPostgresRunner() });
