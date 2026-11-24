/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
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
  return {
    ACCOUNT_WRITE_FAILED: "The account service didn't accept the change.",
    getAccessAccount: async (id: string) => (id in state.roles ? account(id) : null),
    setUserSiteAdmin: async (id: string, enabled: boolean) => {
      const previousRole = state.roles[id] ?? null;
      if (state.beforeWrite) await state.beforeWrite(id);
      state.roles[id] = enabled ? "admin" : null;
      return { ok: true, account: account(id), previousRole };
    },
  };
});

import { revokeSiteAdminSerialized } from "../../src/app/(admin)/organizer/admin/users/site-admin-revocation";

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

/** Poll until some backend is waiting on an advisory lock; fails after 10s. */
async function waitForAdvisoryWaiter(observer: PrismaClient): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = await observer.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`;
    if (rows.length > 0) return;
    if (Date.now() > deadline) throw new Error("Timed out waiting for a revocation blocked on the lock");
    await sleep(20);
  }
}

// The only coverage that sees the real lock; in CI a missing install must fail, not skip.
it("has PostgreSQL server binaries when running in CI", () => {
  if (process.env.CI) expect(POSTGRES_BIN, "install PostgreSQL server binaries (pg_config, initdb, pg_ctl)").not.toBeNull();
});

describe.runIf(Boolean(POSTGRES_BIN))("site admin revocation lock (PostgreSQL, #345)", () => {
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
  }, 60_000);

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
    state.roles = { user_ann: "admin", user_bob: "admin" };
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let firstWrite = true;
    state.beforeWrite = async () => {
      if (!firstWrite) return;
      firstWrite = false;
      await held;
    };

    // Ann revokes Bob and holds the lock across her Clerk write.
    const annRevokesBob = revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_bob" });
    await vi.waitFor(() => expect(firstWrite).toBe(false));
    // Bob revokes Ann; he must wait on the lock rather than run alongside.
    const bobRevokesAnn = revokeSiteAdminSerialized({ actorId: "user_bob", userId: "user_ann" });
    await waitForAdvisoryWaiter(observer);
    release();

    const [ann, bob] = await Promise.all([annRevokesBob, bobRevokesAnn]);
    state.beforeWrite = null;

    expect(ann).toMatchObject({ ok: true, previousRole: "admin" });
    expect(bob).toMatchObject({ ok: false, outcome: "refused" });
    expect(state.roles).toEqual({ user_ann: "admin", user_bob: null });
  }, 30_000);

  it("lets revocations by different admins both go through when an admin remains", async () => {
    state.roles = { user_ann: "admin", user_bob: "admin", user_cy: "admin" };

    const results = await Promise.all([
      revokeSiteAdminSerialized({ actorId: "user_ann", userId: "user_bob" }),
      revokeSiteAdminSerialized({ actorId: "user_cy", userId: "user_ann" }),
    ]);

    // Whichever ran first, the second actor was still an admin when it ran.
    const remaining = Object.values(state.roles).filter((role) => role === "admin");
    expect(remaining.length).toBeGreaterThanOrEqual(1);
    expect(results.filter((result) => result.ok).length).toBeGreaterThanOrEqual(1);
  }, 30_000);
});
