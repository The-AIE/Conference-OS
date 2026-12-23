/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import {
  describeWithPostgres, runConcurrentTransactions,
  waitForPostgresCondition, withPostgresClient,
} from "../helpers/postgres-harness";

const state = vi.hoisted(() => ({ context: undefined as AsyncLocalStorage<{
  client: PrismaClient; actor: string;
}> | undefined }));
state.context = new AsyncLocalStorage();
vi.mock("@/lib/db", () => ({ get prisma() { return state.context!.getStore()!.client; } }));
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

type Operation = "assign" | "revoke";
const success = (operation: Operation) => operation === "assign"
  ? "Check-in assignment saved" : "Check-in assignment revoked";

describeWithPostgres("check-in assignment production action concurrency", (getDb) => {
  async function withFixture<T>(active: boolean, worker: (f: {
    event: { id: string; slug: string };
    row: Awaited<ReturnType<PrismaClient["eventCheckinAssignment"]["create"]>>;
  }) => Promise<T>) {
    const db = getDb().client;
    const unique = randomUUID();
    const event = await db.event.create({ data: {
      slug: `assignment-${unique}`, name: "Concurrency proof",
      startDate: new Date(), endDate: new Date(), timezone: "UTC",
    } });
    try {
      const row = await db.eventCheckinAssignment.create({ data: {
        eventId: event.id, userId: `synthetic-${unique}`, active,
        createdAt: new Date("2020-01-01T00:00:00Z"), createdBy: "synthetic-creator",
        revokedAt: active ? null : new Date("2020-01-02T00:00:00Z"),
        revokedBy: active ? null : "synthetic-original-revoker",
      } });
      return await worker({ event, row });
    } finally {
      // There is deliberately no Event FK/cascade on this model.
      await db.eventCheckinAssignment.deleteMany({ where: { eventId: event.id } });
      await db.event.delete({ where: { id: event.id } });
      expect(await db.eventCheckinAssignment.count({ where: { eventId: event.id } })).toBe(0);
      expect(await db.event.count({ where: { id: event.id } })).toBe(0);
    }
  }
  type Fixture = Parameters<Parameters<typeof withFixture>[1]>[0];
  type Row = Fixture["row"];

  // A real client, never a TransactionClient or method Proxy. Authorization
  // reads and the mutation use exactly the action's production boundaries.
  function action(f: Fixture, operation: Operation, observeCompletion?: () => Promise<void>) {
    return withPostgresClient(getDb(), (client) => state.context!.run({
      client, actor: `synthetic-${operation}`,
    }, async () => {
      const form = new FormData();
      form.set("userId", f.row.userId); form.set("operation", operation);
      const message = await setCheckinAssignment(f.event.slug, "", form);
      await observeCompletion?.();
      return message;
    }));
  }
  async function persisted(f: Fixture) {
    const rows = await getDb().client.eventCheckinAssignment.findMany({
      where: { eventId: f.event.id, userId: f.row.userId },
    });
    expect(rows).toHaveLength(1);
    return rows[0];
  }
  async function completedAction(f: Fixture, operation: Operation) {
    let row!: Row;
    // Observe at the action return, before disconnect can drain any outstanding
    // work. No competing action is started until this read has completed.
    const message = await action(f, operation, async () => { row = await persisted(f); });
    return { message, row };
  }
  function assertState(row: Row, operation: Operation, previous: Row) {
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

  it("releases the external transaction and connection after a missed observation", async () => {
    await withFixture(true, async (f) => {
      let pid = 0;
      await expect(runConcurrentTransactions(getDb(), 1, async (tx) => {
        await tx.$queryRaw`SELECT id FROM "EventCheckinAssignment" WHERE id = ${f.row.id} FOR UPDATE`;
        const [backend] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pid = backend.pid;
        await waitForPostgresCondition("deliberately missing write", async () => false, { timeoutMs: 40 });
      }, { barrierTimeoutMs: 1_000 })).rejects.toThrow(
        "PostgreSQL observation timed out after 40ms: deliberately missing write",
      );
      expect(pid).not.toBe(0);
      await waitForPostgresCondition("failed lock holder disconnected", async () => {
        const rows = await getDb().client.$queryRaw<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity WHERE pid = ${pid}::int`;
        return rows.length === 0;
      });
      expect(await persisted(f)).toEqual(f.row);
      expect(await action(f, "revoke")).toBe(success("revoke"));
      assertState(await persisted(f), "revoke", f.row);
    });
  });

  // Both rounds share ONE disposable server. Every case owns and deletes its
  // fixture, so repetition/retry cannot collide with an earlier event slug.
  describe.each([1, 2])("same-server repetition %i", () => {
    it.each(["assign", "revoke"] as const)("persists %s at completion before a later opposite action supersedes it", async (firstOperation) => {
      await withFixture(true, async (f) => {
        const first = await completedAction(f, firstOperation);
        expect(first.message).toBe(success(firstOperation));
        assertState(first.row, firstOperation, f.row);
        const secondOperation = firstOperation === "assign" ? "revoke" : "assign";
        const second = await completedAction(f, secondOperation);
        expect(second.message).toBe(success(secondOperation));
        assertState(second.row, secondOperation, first.row);
      });
    });

    it("preserves an inactive revocation before a later sequential reactivation", async () => {
      await withFixture(false, async (f) => {
        const revoked = await completedAction(f, "revoke");
        expect(revoked.message).toBe("No active check-in assignment");
        expect(revoked.row).toEqual(f.row);
        const assigned = await completedAction(f, "assign");
        expect(assigned.message).toBe(success("assign"));
        assertState(assigned.row, "assign", f.row);
      });
    });

    it.each(["assign", "revoke"] as const)("queues %s then its opposite behind an external row lock and persists the last writer", async (firstOperation) => {
      await withFixture(true, async (f) => {
        const db = getDb();
        const abort = new AbortController();
        let holder = 0;
        let release = false;
        let holderFailure: unknown;
        const actions: Promise<string>[] = [];
        // Only this external lock holder is transactional. It never runs an
        // action, and every SQL statement in its callback uses its own tx.
        const lock = runConcurrentTransactions(db, 1, async (tx) => {
          await tx.$queryRaw`SELECT id FROM "EventCheckinAssignment" WHERE id = ${f.row.id} FOR UPDATE`;
          const [backend] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          holder = backend.pid;
          await waitForPostgresCondition("external row lock release", async () => release,
            { timeoutMs: 8_000, signal: abort.signal });
        }, { barrierTimeoutMs: 10_000 });
        void lock.catch((error: unknown) => { holderFailure = error; });
        async function observe(description: string, probe: () => Promise<boolean>) {
          await waitForPostgresCondition(description, async () => {
            if (holderFailure) throw holderFailure;
            return probe();
          });
        }
        function start(operation: Operation) {
          const done = action(f, operation);
          // Observe a rejection immediately; finally still drains every worker.
          void done.catch(() => undefined);
          actions.push(done);
        }
        async function blockedBy(pid: number, exclude = 0) {
          return db.client.$queryRaw<{ pid: number }[]>`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND pid <> ${exclude}::int AND ${pid}::int = ANY(pg_blocking_pids(pid))`;
        }
        try {
          await observe("external row lock acquired", async () => holder !== 0);
          start(firstOperation);
          let firstPid = 0;
          await observe("first production write blocked on external row lock", async () => {
            const rows = await blockedBy(holder);
            firstPid = rows[0]?.pid ?? 0;
            return firstPid !== 0;
          });
          const secondOperation = firstOperation === "assign" ? "revoke" : "assign";
          start(secondOperation);
          await observe("second production write queued behind first production write", async () => {
            return (await blockedBy(firstPid)).length === 1;
          });
          // Both actions reached SQL after authorization, but neither can write
          // yet. No claim of an action-held commit or pre-write JS barrier.
          expect(await persisted(f)).toEqual(f.row);
          release = true;
          await lock;
          expect(await Promise.all(actions)).toEqual([success(firstOperation), success(secondOperation)]);
          const final = await persisted(f);
          if (secondOperation === "assign") {
            assertState(final, "assign", f.row);
          } else {
            // The later revoke preserves the earlier grant's fresh attribution.
            expect(final.createdBy).toBe("synthetic-assign");
            expect(final.createdAt.getTime()).toBeGreaterThan(f.row.createdAt.getTime());
            assertState(final, "revoke", { ...f.row, createdAt: final.createdAt, createdBy: final.createdBy });
          }
          // A competing write may supersede success before JS resumes. These
          // overlap cases prove final ordering; the cases above prove isolated
          // response/persistence boundaries, including ACTIVE revoke -> assign.
        } finally {
          release = true;
          abort.abort();
          await Promise.allSettled([lock, ...actions]);
        }
      });
    });
  });
});
