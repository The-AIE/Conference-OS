/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  client: null as unknown,
  roles: {} as Record<string, string | null>,
  /** Holds each Clerk revocation open until the test releases it. */
  beforeWrite: null as null | ((userId: string) => Promise<void>),
  /** Makes the next write fail after landing, and every read after it fail. */
  loseNextWriteResponse: false,
  /** Makes the next write fail in transit without landing (yet). */
  failNextWriteInTransit: false,
  readsFail: false,
  writes: [] as string[],
}));

vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, property) {
        const client = state.client as Record<PropertyKey, unknown> | null;
        if (!client) throw new Error("PostgreSQL test client is not ready");
        const value = client[property];
        return typeof value === "function" ? value.bind(client) : value;
      },
    }
  ),
}));

// An in-memory Clerk: the lock, not Clerk, is what serializes revocations.
vi.mock("@/lib/mcp-admin-users", () => {
  const account = (id: string) => ({
    id,
    email: `${id}@example.com`,
    verifiedPrimaryEmail: `${id}@example.com`,
    firstName: id,
    lastName: null,
    role: state.roles[id] ?? null,
    mcpAdmin: false,
  });
  const WRITE_FAILED = "The account service didn't accept the change.";
  return {
    getAccessAccount: async (id: string) => {
      if (state.readsFail) throw new Error("clerk 503");
      return id in state.roles ? account(id) : null;
    },
    setUserSiteAdmin: async (id: string, enabled: boolean) => {
      const previousRole = state.roles[id] ?? null;
      if (state.beforeWrite) await state.beforeWrite(id);
      if (state.failNextWriteInTransit) {
        state.failNextWriteInTransit = false;
        return { ok: false, error: WRITE_FAILED, reason: "write-failed" };
      }
      state.writes.push(id);
      state.roles[id] = enabled ? "admin" : null;
      if (state.loseNextWriteResponse) {
        state.loseNextWriteResponse = false;
        state.readsFail = true;
        return { ok: false, error: WRITE_FAILED, reason: "write-failed" };
      }
      return { ok: true, account: account(id), previousRole };
    },
  };
});

import {
  REVOCATION_LEASE_TTL_MS,
  revokeSiteAdminSerialized,
} from "../../src/app/(admin)/organizer/admin/users/site-admin-revocation";

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return existsSync(join(directory, "initdb")) && existsSync(join(directory, "pg_ctl"))
      ? directory
      : null;
  } catch {
    return null;
  }
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!port) throw new Error("Could not reserve a PostgreSQL test port");
  return port;
}

const POSTGRES_BIN = postgresBinDir();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function reset(roles: Record<string, string | null>) {
  state.roles = roles;
  state.beforeWrite = null;
  state.loseNextWriteResponse = false;
  state.failNextWriteInTransit = false;
  state.readsFail = false;
  state.writes = [];
}

// The only coverage that sees the real lease row; in CI a missing install must fail, not skip.
it("has PostgreSQL server binaries when running in CI", () => {
  if (process.env.CI) expect(POSTGRES_BIN, "install PostgreSQL server binaries (pg_config, initdb, pg_ctl)").not.toBeNull();
});

describe.runIf(Boolean(POSTGRES_BIN))("site admin revocation lease (PostgreSQL, #345)", () => {
  let directory = "";
  let dataDirectory = "";
  let serverStarted = false;
  let client: PrismaClient;
  let observer: PrismaClient;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cos-site-admin-lock-"));
    dataDirectory = join(directory, "data");
    const port = await availablePort();
    const bin = POSTGRES_BIN as string;
    execFileSync(
      join(bin, "initdb"),
      ["-D", dataDirectory, "--auth=trust", "--username=postgres", "--encoding=UTF8", "--no-locale"],
      { stdio: "ignore" }
    );
    execFileSync(
      join(bin, "pg_ctl"),
      ["-D", dataDirectory, "-l", join(directory, "postgres.log"), "-o", `-F -p ${port} -h 127.0.0.1 -k ${directory}`, "-w", "start"],
      { stdio: "ignore" }
    );
    serverStarted = true;
    const url = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    observer = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    state.client = client;
    // The claim ledger exactly as the committed migration creates it.
    await client.$executeRawUnsafe(
      await readFile(join(process.cwd(), "prisma/migrations/20260810300000_idempotency_key_primitive/migration.sql"), "utf8")
    );
  }, 60_000);

  const leaseRow = async () =>
    (
      await client.$queryRaw<{ status: string; claimedAt: Date }[]>`
        SELECT status::text AS status, "claimedAt" FROM "IdempotencyClaim"
        WHERE scope = 'users-and-roles.site-admin-revocation' AND "idempotencyKey" = 'lease'`
    )[0] ?? null;

  afterAll(async () => {
    state.client = null;
    await client?.$disconnect();
    await observer?.$disconnect();
    if (serverStarted) {
      execFileSync(join(POSTGRES_BIN as string, "pg_ctl"), ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        stdio: "ignore",
      });
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("lets only one of two admins revoking each other go through, leaving one site admin", async () => {
    reset({ user_ann: "admin", user_bob: "admin" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    state.beforeWrite = async (id) => {
      if (id === "user_bob") await held;
    };

    // Ann revokes Bob and holds the lease across her Clerk write.
    const annRevokesBob = revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_bob" });
    let bobRevokesAnn: Promise<unknown> | null = null;
    try {
      await vi.waitFor(async () => expect((await leaseRow())?.status).toBe("CLAIMED"));
      // Bob revokes Ann; he must wait for the lease rather than run alongside.
      bobRevokesAnn = revokeSiteAdminSerialized({ actorId: "user_bob", userId: "user_ann" });
      await sleep(700);
      expect(state.writes).toEqual([]);
    } finally {
      release();
    }

    const [ann, bob] = await Promise.all([annRevokesBob, bobRevokesAnn]);

    expect(ann).toMatchObject({ ok: true, previousRole: "admin" });
    expect(bob).toMatchObject({ ok: false, outcome: "refused" });
    expect(state.writes).toEqual(["user_bob"]);
    expect(state.roles).toEqual({ user_ann: "admin", user_bob: null });
    expect((await leaseRow())?.status).toBe("COMPLETED");
  }, 30_000);

  it("lets two revocations by admins who are not targets both go through, one after the other", async () => {
    reset({ user_ann: "admin", user_bob: "admin", user_cy: "admin", user_dee: "admin" });

    const results = await Promise.all([
      revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_cy" }),
      revokeSiteAdminSerialized({ actorId: "user_bob", userId: "user_dee" }),
    ]);

    expect(results).toMatchObject([
      { ok: true, previousRole: "admin" },
      { ok: true, previousRole: "admin" },
    ]);
    expect(state.roles).toEqual({ user_ann: "admin", user_bob: "admin", user_cy: null, user_dee: null });
  }, 30_000);

  it("keeps others out for as long as a Clerk write is pending, with no timeout releasing it", async () => {
    reset({ user_ann: "admin", user_bob: "admin" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    state.beforeWrite = async (id) => {
      if (id === "user_bob") await held;
    };

    const annRevokesBob = revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_bob" });
    try {
      await vi.waitFor(async () => expect((await leaseRow())?.status).toBe("CLAIMED"));
      // Bob gives up waiting while Ann's write is still in flight.
      const bob = await revokeSiteAdminSerialized({ actorId: "user_bob", userId: "user_ann" });
      expect(bob).toMatchObject({ ok: false, outcome: "refused", error: expect.stringMatching(/still running/) });
      expect(state.writes).toEqual([]);
    } finally {
      release();
    }

    expect(await annRevokesBob).toMatchObject({ ok: true });
    expect(state.roles).toEqual({ user_ann: "admin", user_bob: null });
  }, 30_000);

  it("holds the lease after an unconfirmed write until it expires, then lets the next one take it", async () => {
    reset({ user_ann: "admin", user_bob: "admin", user_cy: "admin" });
    state.loseNextWriteResponse = true;

    const lost = await revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_bob" });
    expect(lost).toMatchObject({ ok: false, outcome: "unknown" });
    expect((await leaseRow())?.status).toBe("CLAIMED");

    // Age the lease past its TTL, as if the unconfirmed request had died long ago.
    state.readsFail = false;
    await client.$executeRaw`
      UPDATE "IdempotencyClaim" SET "claimedAt" = ${new Date(Date.now() - REVOCATION_LEASE_TTL_MS - 1_000)}
      WHERE scope = 'users-and-roles.site-admin-revocation'`;

    const next = await revokeSiteAdminSerialized({ actorId: "user_cy", userId: "user_ann" });
    expect(next).toMatchObject({ ok: true, previousRole: "admin" });
    expect((await leaseRow())?.status).toBe("COMPLETED");
  }, 30_000);

  it("keeps the lease when a failed write still reads as admin, so a late landing can't race a mutual revoke", async () => {
    reset({ user_ann: "admin", user_bob: "admin" });
    state.failNextWriteInTransit = true;

    // Ann's revoke of Bob fails in transit; Bob still reads as an admin.
    const ann = await revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_bob" });
    expect(ann).toMatchObject({ ok: false, outcome: "unknown" });
    expect((await leaseRow())?.status).toBe("CLAIMED");

    // Bob can't revoke Ann while Ann's write might still land.
    const bob = await revokeSiteAdminSerialized({ actorId: "user_bob", userId: "user_ann" });
    expect(bob).toMatchObject({ ok: false, outcome: "refused", error: expect.stringMatching(/still running/) });
    expect(state.roles).toEqual({ user_ann: "admin", user_bob: "admin" });
  }, 30_000);
});
