/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const state = vi.hoisted(() => ({ context: undefined as AsyncLocalStorage<{
  tx: Prisma.TransactionClient; actor: string;
}> | undefined }));
state.context = new AsyncLocalStorage();
vi.mock("@/lib/db", () => ({ get prisma() { return state.context!.getStore()!.tx; } }));
vi.mock("@/lib/identity/provider", async (original) => ({
  ...await original<typeof import("@/lib/identity/provider")>(),
  isIdentityProviderConfigured: () => true,
  getIdentityProvider: () => ({
    isConfigured: () => true,
    getSubject: async () => state.context!.getStore()!.actor,
    resolveActor: async () => ({ status: "ok", subject: state.context!.getStore()!.actor,
      actor: { id: state.context!.getStore()!.actor, role: "admin" } }),
  }),
}));
import { setCheckinAssignment } from "@/app/(admin)/organizer/events/[slug]/checkin/assignment-actions";

function signal<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describeWithPostgres("check-in assignment production action concurrency", (getDb) => {
  async function fixture(slug: string, active = true) {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug, name: "Concurrency proof", startDate: new Date(), endDate: new Date(), timezone: "UTC",
    } });
    const row = await db.eventCheckinAssignment.create({ data: {
      eventId: event.id, userId: "synthetic-staff", active,
      createdAt: new Date("2020-01-01T00:00:00Z"), createdBy: "synthetic-creator",
      revokedAt: active ? null : new Date("2020-01-02T00:00:00Z"),
      revokedBy: active ? null : "synthetic-original-revoker",
    } });
    return { event, row, where: { eventId: event.id, userId: row.userId } };
  }

  // The real action, auth and SQL run on a dedicated transaction client. Only
  // identity-provider I/O and db injection are substituted. Holding commit lets
  // an independent reader prove what each successful operation persisted.
  function action(f: Awaited<ReturnType<typeof fixture>>, operation: "assign" | "revoke", pauseBefore = false) {
    const entered = signal<number>(), proceed = signal(), written = signal<{
      message: string; row: typeof f.row;
    }>(), commit = signal();
    if (!pauseBefore) proceed.resolve();
    const done = getDb().newClient().$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const routed = pauseBefore ? new Proxy(tx, { get(target, property) {
        if (property !== "eventCheckinAssignment") return Reflect.get(target, property);
        return new Proxy(tx.eventCheckinAssignment, { get(delegate, method) {
          if (method !== "upsert") return Reflect.get(delegate, method);
          return async (args: Prisma.EventCheckinAssignmentUpsertArgs) => {
            entered.resolve(pid);
            await proceed.promise;
            return delegate.upsert(args);
          };
        } });
      } }) : tx;
      if (!pauseBefore) entered.resolve(pid);
      return state.context!.run({ tx: routed, actor: `synthetic-${operation}` }, async () => {
        const form = new FormData();
        form.set("userId", f.row.userId); form.set("operation", operation);
        const message = await setCheckinAssignment(f.event.slug, "", form);
        const row = await tx.eventCheckinAssignment.findUniqueOrThrow({ where: { id: f.row.id } });
        written.resolve({ message, row });
        await commit.promise;
        return { message, row };
      });
    }, { timeout: 20_000, isolationLevel: "ReadCommitted" });
    // Surface transaction failures at a barrier, without unhandled rejections.
    const failed = done.then(() => { throw new Error("Transaction ended before barrier"); });
    void failed.catch(() => undefined);
    return { entered: Promise.race([entered.promise, failed]),
      written: Promise.race([written.promise, failed]), done,
      release: () => { proceed.resolve(); commit.resolve(); } };
  }

  async function assertBlocked(waiter: number, holder: number) {
    const db = getDb().client;
    const deadline = Date.now() + 10_000;
    // Poll actual lock state, never elapsed time as proof of an interleaving.
    while (Date.now() < deadline) {
      const [row] = await db.$queryRaw<{ blocked: boolean }[]>`
        SELECT ${holder}::int = ANY(pg_blocking_pids(${waiter}::int)) AS blocked`;
      if (row.blocked) return;
    }
    throw new Error("Second production action did not block on the first transaction");
  }

  function assertState(row: Awaited<ReturnType<typeof fixture>>["row"], operation: "assign" | "revoke", previous: typeof row) {
    expect({ id: row.id, eventId: row.eventId, userId: row.userId }).toEqual({
      id: previous.id, eventId: previous.eventId, userId: previous.userId,
    });
    if (operation === "assign") {
      expect(row).toMatchObject({ active: true, createdBy: "synthetic-assign", revokedAt: null, revokedBy: null });
      expect(row.createdAt.getTime()).toBeGreaterThan(previous.createdAt.getTime());
    } else {
      expect(row).toMatchObject({ active: false, createdAt: previous.createdAt,
        createdBy: previous.createdBy, revokedAt: expect.any(Date), revokedBy: "synthetic-revoke" });
    }
  }

  it.each(["assign", "revoke"] as const)("persists %s before its blocked opposite operation without changing identity", async (firstOperation) => {
    const f = await fixture(`held-${firstOperation}`);
    const db = getDb().client;
    const first = action(f, firstOperation);
    let second: ReturnType<typeof action> | undefined;
    try {
      const firstPid = await first.entered;
      const firstWrite = await first.written;
      assertState(firstWrite.row, firstOperation, f.row);
      expect(await db.eventCheckinAssignment.findMany({ where: f.where })).toEqual([f.row]);
      const secondOperation = firstOperation === "assign" ? "revoke" : "assign";
      second = action(f, secondOperation);
      await assertBlocked(await second.entered, firstPid);
      first.release();
      expect((await first.done).message).toBe(firstOperation === "assign" ? "Check-in assignment saved" : "Check-in assignment revoked");
      const secondWrite = await second.written;
      // Second action has executed but cannot commit yet. Read first's commit
      // through the independent client, not a transaction-local mock/snapshot.
      expect(await db.eventCheckinAssignment.findMany({ where: f.where })).toEqual([firstWrite.row]);
      assertState(secondWrite.row, secondOperation, firstWrite.row);
      second.release();
      expect((await second.done).message).toBe(secondOperation === "assign" ? "Check-in assignment saved" : "Check-in assignment revoked");
      expect(await db.eventCheckinAssignment.findMany({ where: f.where })).toEqual([secondWrite.row]);
    } finally {
      first.release(); second?.release();
      await Promise.allSettled([first.done, ...(second ? [second.done] : [])]);
    }
  });

  it("does not claim a revocation or replace its attribution while overlapping reactivation has not written", async () => {
    const f = await fixture("revoked-before-reactivation", false);
    const db = getDb().client;
    const assignment = action(f, "assign", true);
    let revocation: ReturnType<typeof action> | undefined;
    try {
      await assignment.entered; // Real assignment action paused just before upsert.
      revocation = action(f, "revoke");
      const revoked = await revocation.written;
      expect(revoked.message).toBe("No active check-in assignment");
      expect(revoked.row).toEqual(f.row);
      revocation.release();
      expect((await revocation.done).message).toBe("No active check-in assignment");
      expect(await db.eventCheckinAssignment.findMany({ where: f.where })).toEqual([f.row]);
      assignment.release();
      const assigned = await assignment.done;
      expect(assigned.message).toBe("Check-in assignment saved");
      assertState(assigned.row, "assign", f.row);
      expect(await db.eventCheckinAssignment.findMany({ where: f.where })).toEqual([assigned.row]);
    } finally {
      assignment.release(); revocation?.release();
      await Promise.allSettled([assignment.done, ...(revocation ? [revocation.done] : [])]);
    }
  });
});
