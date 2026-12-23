/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PrismaClient, Prisma } from "../../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { clerkIdentityProvider } from "../../src/lib/identity/clerk";
import { assertHarnessDatabaseUrl, type ThrowawayPostgres } from "../helpers/postgres-harness";

/** Keep assertion diffs and Prisma parameters out of the reporter, including on failure. */
export function proofCase<Args extends unknown[]>(work: (...args: Args) => Promise<void>) {
  return async (...args: Args) => {
    try { await work(...args); }
    catch (error) {
      const location = error instanceof Error ? error.stack?.match(/data-subject-concurrency\.integration\.ts:(\d+):(\d+)/) : undefined;
      throw new Error(location ? `Proof case failed at line ${location[1]}:${location[2]}` : "Proof case failed");
    }
  };
}

export type Call = { tx: boolean; model: string; method: string; args: unknown[]; run: () => Promise<unknown> };
export type Hooks = {
  query?: (call: Call) => Promise<unknown>;
  beforeCommit?: () => Promise<void>;
  afterCommit?: (isolation: string) => Promise<void>;
};
export function barrier(parties = 2) {
  let arrived = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return async () => {
    if (++arrived === parties) release();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([ready, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Proof barrier timed out")), 10000);
    })]); } finally { clearTimeout(timer); }
  };
}

export function fixture(harness: ThrowawayPostgres) {
  const url = harness.databaseUrl;
  assertHarnessDatabaseUrl(url, Number(new URL(url).port));
  const prefix = `ep${randomUUID().replaceAll("-", "")}`;
  type ProofClient = PrismaClient<"query">;
  const clients: ProofClient[] = [];
  const metrics = { queries: 0, transactions: 0, conflicts: 0, maxTransactionMs: 0 };
  const makeClient = () => {
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 }), log: [{ emit: "event", level: "query" }] });
    client.$on("query", () => { metrics.queries++; });
    clients.push(client);
    return client;
  };
  const db = makeClient(), rival = makeClient();
  const hooks: Hooks = {};
  function wrap(client: ProofClient, boundary: Hooks = hooks): ProofClient {
    let active = false;
    const proxy = (target: object, tx: boolean): object => new Proxy(target, {
      get(object, key) {
        const value = Reflect.get(object, key);
        if (key === "$transaction" && !tx) return async (work: (tx: object) => Promise<unknown>, options: { isolationLevel?: Prisma.TransactionIsolationLevel; maxWait?: number; timeout?: number }) => {
          assert.equal(active, false, "No overlapping transaction on a one-connection client");
          active = true;
          metrics.transactions++;
          const started = performance.now();
          try {
            const result = await client.$transaction(async inner => {
              const result = await work(proxy(inner, true));
              await boundary.beforeCommit?.();
              return result;
            }, options);
            active = false;
            await boundary.afterCommit?.(options?.isolationLevel ?? "");
            return result;
          } catch (error) {
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") metrics.conflicts++;
            throw error;
          } finally {
            active = false;
            metrics.maxTransactionMs = Math.max(metrics.maxTransactionMs, performance.now() - started);
          }
        };
        const invoke = (model: string, method: string, owner: object, fn: (...args: unknown[]) => unknown) => async (...args: unknown[]) => {
          assert.ok(tx || !active, "Root-client query inside transaction callback");
          const call = { tx, model, method, args, run: async () => Reflect.apply(fn, owner, args) };
          return boundary.query ? boundary.query(call) : call.run();
        };
        if (typeof value === "function") return invoke("", String(key), object, value);
        if (value && typeof value === "object" && !String(key).startsWith("_")) return new Proxy(value, {
          get(delegate, method) {
            const fn = Reflect.get(delegate, method);
            return typeof fn === "function" ? invoke(String(key), String(method), delegate, fn) : fn;
          },
        });
        return value;
      },
    });
    return proxy(client, false) as ProofClient;
  }
  const originalOwners = clerkIdentityProvider.findUserIdsWithVerifiedEmail;
  const originalAddresses = clerkIdentityProvider.findVerifiedEmailsForUser;
  const verified = new Map<string, string[]>();
  let providerReads = 0;
  // Only the external identity boundary is substituted; Prisma and service modules stay real.
  clerkIdentityProvider.findUserIdsWithVerifiedEmail = async email => { providerReads++; return verified.get(email) ?? []; };
  clerkIdentityProvider.findVerifiedEmailsForUser = async account => [...verified].filter(([, ids]) => ids.includes(account)).map(([email]) => email);
  const id = (name: string) => `${prefix}-${name}`;
  const emails = new Set<string>();
  const email = (name: string) => { const address = `${id(name)}@example.invalid`; emails.add(address); return address; };
  const input = (subjectEmail: string) => ({ subjectEmail, requestedByClerkId: "admin_proof", eventId: id("event"), confirm: true as const });
  async function seed() {
    await db.event.create({ data: { id: id("event"), slug: id("event"), name: "Synthetic proof", startDate: new Date(), endDate: new Date() } });
    await db.ticketType.create({ data: { id: id("ticket"), eventId: id("event"), name: "Synthetic", price: 100, quantity: 100 } });
    await db.registrationQuestion.create({ data: { id: id("question"), eventId: id("event"), label: "Synthetic", type: "TEXT" } });
  }
  async function registration(name: string, address = email(name), extra: Partial<Prisma.RegistrationUncheckedCreateInput> = {}) {
    return db.registration.create({ data: { id: id(name), eventId: id("event"), ticketTypeId: id("ticket"), firstName: "Synthetic Given", lastName: "Synthetic Family", email: address, ...extra } });
  }
  async function preference(name: string, address = email(name)) {
    return db.commPreference.create({ data: { id: id(name), email: address, channel: "email", category: "marketing" } });
  }
  async function cleanup() {
    delete hooks.query; delete hooks.beforeCommit; delete hooks.afterCommit;
    clerkIdentityProvider.findUserIdsWithVerifiedEmail = originalOwners;
    clerkIdentityProvider.findVerifiedEmailsForUser = originalAddresses;
    const startsWith = { startsWith: prefix };
    const requests = await db.dataSubjectRequest.findMany({ where: { eventId: id("event") }, select: { id: true } });
    const requestIds = requests.map(row => row.id);
    // Sequential FK order also removes service-generated receipts whose ids have no fixture prefix.
    await db.auditLog.deleteMany({ where: { OR: [{ id: startsWith }, { entityType: "DataSubjectRequest", entityId: { in: requestIds } }] } });
    await db.domainEvent.deleteMany({ where: { OR: [{ id: startsWith }, ...requestIds.map(requestId => ({ payload: { path: ["requestId"], equals: requestId } }))] } });
    await db.dataSubjectRequest.deleteMany({ where: { OR: [{ id: startsWith }, { id: { in: requestIds } }] } });
    await db.commPreference.deleteMany({ where: { id: startsWith } });
    await db.volunteerWaiverAcceptance.deleteMany({ where: { id: startsWith } });
    await db.volunteerWaiverVersion.deleteMany({ where: { id: startsWith } });
    await db.volunteerProfile.deleteMany({ where: { id: startsWith } });
    await db.registrationAnswer.deleteMany({ where: { registration: { eventId: id("event") } } });
    await db.registration.deleteMany({ where: { eventId: id("event") } });
    await db.ticketOrder.deleteMany({ where: { id: startsWith } });
    await db.sponsor.deleteMany({ where: { id: startsWith } });
    await db.organization.deleteMany({ where: { id: startsWith } });
    await db.event.deleteMany({ where: { id: id("event") } });
    const counts = await Promise.all([
      db.event.count({ where: { id: startsWith } }),
      db.ticketType.count({ where: { id: startsWith } }),
      db.registrationQuestion.count({ where: { id: startsWith } }),
      db.registration.count({ where: { id: startsWith } }),
      db.ticketOrder.count({ where: { id: startsWith } }),
      db.volunteerProfile.count({ where: { id: startsWith } }),
      db.volunteerWaiverVersion.count({ where: { id: startsWith } }),
      db.volunteerWaiverAcceptance.count({ where: { id: startsWith } }),
      db.commPreference.count({ where: { id: startsWith } }),
      db.organization.count({ where: { id: startsWith } }),
      db.auditLog.count({ where: { id: startsWith } }),
      db.domainEvent.count({ where: { id: startsWith } }),
      db.dataSubjectRequest.count({ where: { id: startsWith } }),
      db.sponsor.count({ where: { id: startsWith } }),
      db.session.count({ where: { id: startsWith } }),
      db.cfpSubmission.count({ where: { id: startsWith } }),
    ]);
    assert.ok(counts.every(count => count === 0), "Proof prefix cleanup");
    assert.equal(await db.auditLog.count({ where: { entityType: "DataSubjectRequest", entityId: { in: requestIds } } }), 0);
    if (requestIds.length) assert.equal(await db.domainEvent.count({ where: { OR: requestIds.map(requestId => ({ payload: { path: ["requestId"], equals: requestId } })) } }), 0);
    const leftovers = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM "DataSubjectRequest" WHERE "eventId" = ${id("event")}`;
    assert.equal(Number(leftovers[0].count), 0, "Proof ledger cleanup");
  }
  async function provenance() {
    const migrations = readdirSync("prisma/migrations").filter(name => /^\d/.test(name)).sort();
    const applied = await db.$queryRaw<Array<{ migration_name: string; checksum: string }>>`SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`;
    const expected = migrations.map(name => ({ migration_name: name, checksum: createHash("sha256").update(readFileSync(`prisma/migrations/${name}/migration.sql`)).digest("hex") }));
    assert.deepEqual(applied, expected, "All committed migrations must be deployed without drift");
    return { migrations: applied.length,
      migrationFingerprint: createHash("sha256").update(JSON.stringify(expected)).digest("hex") };
  }
  return { db, rival, makeClient, wrap, hooks, metrics, verified, emails, id, email, input, seed, registration, preference, cleanup, provenance,
    providerReads: () => providerReads, close: async () => { await Promise.all(clients.map(client => client.$disconnect())); } };
}
