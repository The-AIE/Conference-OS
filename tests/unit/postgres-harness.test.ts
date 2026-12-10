/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Harness contract tests. The child-process runner is injected, so this file
 * never executes initdb, pg_ctl, or postgres.
 */

import { existsSync, readFileSync } from "node:fs";
import type { execFile as ExecFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PrismaClient } from "@prisma/client";
import pg from "pg";
import { describe, expect, it } from "vitest";
import {
  assertHarnessDatabaseUrl,
  assertMigrateChildEnv,
  createDefaultChildProcessRunner,
  createSetsidPostgresRunner,
  describeWithPostgres,
  harnessPgPoolConfig,
  missingPostgresBinaries,
  PostgresHarnessError,
  postgresAvailable,
  postgresRequired,
  probeLoopbackPort,
  runConcurrentTransactions,
  waitForPostgresCondition,
  withPostgresClient,
  startThrowawayPostgres,
  type BinaryLookup,
  type BinaryName,
  type ChildProcessRequest,
  type ChildProcessResult,
  type ChildProcessRunner,
  type PostgresSuiteRegistrar,
  type ThrowawayPostgres,
} from "../helpers/postgres-harness";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIN_DIR = "/usr/lib/postgresql/16/bin";
const AMBIENT_DATABASE_URL = "postgresql://ambient-placeholder.invalid/blocked";
const AMBIENT_DIRECT_URL = "postgresql://direct-placeholder.invalid/blocked";

const presentLookup: BinaryLookup = (name) => join(BIN_DIR, name);
const missingLookup: BinaryLookup = () => null;

function ok(): ChildProcessResult {
  return { code: 0, stdout: "", stderr: "", timedOut: false };
}

function fail(stderr: string, timedOut = false): ChildProcessResult {
  return { code: 1, stdout: "", stderr, timedOut };
}

function argAfter(args: string[], flag: string): string {
  const index = args.indexOf(flag);
  if (index < 0 || index + 1 >= args.length) {
    throw new Error(`missing ${flag} in ${args.join(" ")}`);
  }
  return args[index + 1];
}

type Script = {
  failInitdb?: boolean;
  failPgCtl?: string | null;
  collideTimes?: number;
  failReadiness?: boolean;
  failCreatedb?: boolean;
  failMigrate?: boolean;
  migrateStderr?: string;
  stopQueue?: ChildProcessResult[];
};

function scriptedRunner(script: Script = {}) {
  const calls: ChildProcessRequest[] = [];
  const dirs: string[] = [];
  const stopQueue = [...(script.stopQueue ?? [])];
  let collisions = 0;
  const run: ChildProcessRunner = async (input) => {
    calls.push(input);
    const base = basename(input.command);
    if (base === "initdb") {
      dirs.push(dirname(argAfter(input.args, "-D")));
      return script.failInitdb ? fail("initdb exploded") : ok();
    }
    if (base === "pg_ctl" && input.args.includes("start")) {
      if (script.failPgCtl) return fail(script.failPgCtl);
      if (script.collideTimes && collisions < script.collideTimes) {
        collisions += 1;
        return fail('LOG: could not bind IPv4 address "127.0.0.1": Address already in use');
      }
      return ok();
    }
    if (base === "pg_ctl" && input.args.includes("stop")) {
      return stopQueue.shift() ?? ok();
    }
    if (base === "pg_isready") {
      return script.failReadiness ? fail("rejecting connections") : ok();
    }
    if (base === "createdb") {
      return script.failCreatedb ? fail("createdb: database creation failed") : ok();
    }
    if (input.args.includes("migrate") || base === "fail-migrate") {
      return script.failMigrate ? fail(script.migrateStderr ?? "migration exploded") : ok();
    }
    return ok();
  };
  return { run, calls, dirs };
}

function fakePrismaClient(): PrismaClient {
  return {
    $disconnect: async () => undefined,
  } as unknown as PrismaClient;
}

describe("loopback probe", () => {
  it("reports ECONNREFUSED for a closed loopback port and OK while it accepts", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    expect(await probeLoopbackPort(port, 500)).toBe("OK");
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    expect(await probeLoopbackPort(port, 500)).toBe("ECONNREFUSED");
  });
});

async function startScripted(
  script: Script = {},
  options: Parameters<typeof startThrowawayPostgres>[0] = {},
) {
  const runner = scriptedRunner(script);
  const seenUrls: string[] = [];
  const db = await startThrowawayPostgres({
    lookup: presentLookup,
    createClient:
      options.createClient ??
      ((url) => {
        seenUrls.push(url);
        return fakePrismaClient();
      }),
    ...options,
    runChild: options.runChild ?? runner.run,
  });
  return { db, runner, seenUrls };
}

describe("postgres binary lookup", () => {
  it("treats a null or empty lookup result as missing", () => {
    expect(postgresAvailable(presentLookup)).toBe(true);
    expect(postgresAvailable(missingLookup)).toBe(false);
    const emptyPostgres: BinaryLookup = (name) => (name === "postgres" ? "" : join(BIN_DIR, name));
    expect(missingPostgresBinaries(emptyPostgres)).toEqual(["postgres"]);
    expect(postgresAvailable(emptyPostgres)).toBe(false);
  });

  it("accepts only the exact string 1 for COS_REQUIRE_POSTGRES", () => {
    expect(postgresRequired({ COS_REQUIRE_POSTGRES: "1" })).toBe(true);
    for (const value of ["true", "yes", "0", "", "2", " 1", "1 "]) {
      expect(postgresRequired({ COS_REQUIRE_POSTGRES: value })).toBe(false);
    }
    expect(postgresRequired({})).toBe(false);
  });
});

describe("harness database URL guard", () => {
  const port = 54321;
  const good = `postgresql://postgres@127.0.0.1:${port}/conference_os_test`;

  it("accepts the loopback throwaway URL", () => {
    expect(() => assertHarnessDatabaseUrl(good, port)).not.toThrow();
  });

  it.each([
    ["not a url", "not a url"],
    ["wrong protocol", "mysql://postgres@127.0.0.1:54321/conference_os_test"],
    ["localhost", "postgresql://postgres@localhost:54321/conference_os_test"],
    ["non-loopback", "postgresql://postgres@10.1.2.3:54321/conference_os_test"],
    ["wrong port", "postgresql://postgres@127.0.0.1:1/conference_os_test"],
    ["wrong database", "postgresql://postgres@127.0.0.1:54321/postgres"],
    ["wrong user", "postgresql://root@127.0.0.1:54321/conference_os_test"],
    ["password", "postgresql://postgres:secret@127.0.0.1:54321/conference_os_test"],
    ["query", "postgresql://postgres@127.0.0.1:54321/conference_os_test?sslmode=require"],
  ])("rejects %s before any connection", (_label, url) => {
    expect(() => assertHarnessDatabaseUrl(url, port)).toThrow(PostgresHarnessError);
    try {
      assertHarnessDatabaseUrl(url, port);
    } catch (error) {
      expect(error).toBeInstanceOf(PostgresHarnessError);
      expect((error as PostgresHarnessError).phase).toBe("url");
      expect((error as Error).message).not.toContain("secret");
    }
  });
});

describe("migrate child environment", () => {
  const url = "postgresql://postgres@127.0.0.1:54321/conference_os_test";

  it("allows PATH plus the harness DATABASE_URL only", () => {
    expect(() =>
      assertMigrateChildEnv(
        { PATH: "/usr/bin", DATABASE_URL: url, DOTENV_CONFIG_PATH: "/tmp/empty" },
        url,
      ),
    ).not.toThrow();
  });

  it.each(["DIRECT_URL", "SHADOW_DATABASE_URL", "POSTGRES_HOST", "PGHOST", "PGPASSWORD"])(
    "refuses inherited %s",
    (key) => {
      expect(() =>
        assertMigrateChildEnv(
          { PATH: "/usr/bin", DATABASE_URL: url, [key]: AMBIENT_DATABASE_URL },
          url,
        ),
      ).toThrow(new RegExp(key));
    },
  );

  it("refuses a DATABASE_URL that is not the harness URL", () => {
    expect(() =>
      assertMigrateChildEnv({ DATABASE_URL: AMBIENT_DATABASE_URL }, url),
    ).toThrow(/not the harness URL|127\.0\.0\.1/);
  });
});

describe("startThrowawayPostgres", () => {
  it("does not read ambient datasource variables and migrates only the harness URL", async () => {
    const reads: string[] = [];
    const original = process.env;
    const placeholders: Record<string, string> = {
      DATABASE_URL: AMBIENT_DATABASE_URL,
      DIRECT_URL: AMBIENT_DIRECT_URL,
      SHADOW_DATABASE_URL: "postgresql://shadow-placeholder.invalid/blocked",
      PGHOST: "ambient-pg-host.invalid",
      PGPORT: "5432",
      PGUSER: "ambient",
      PGPASSWORD: "ambient-secret",
      PGDATABASE: "production",
      POSTGRES_HOST: "ambient-postgres-host.invalid",
    };
    const proxy = new Proxy(original, {
      get(target, prop, receiver) {
        if (typeof prop === "string") reads.push(prop);
        if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(placeholders, prop)) {
          return placeholders[prop];
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
      set(target, prop, value, receiver) {
        return Reflect.set(target, prop, value, receiver);
      },
      has(target, prop) {
        return Reflect.has(target, prop);
      },
      ownKeys(target) {
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, prop) {
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    const runner = scriptedRunner();
    const owned: string[] = [];
    const foreign = await mkdtemp(join(tmpdir(), "cos-pg-harness-"));
    let migrateEnv: NodeJS.ProcessEnv | undefined;
    let dotenvBody = "unread";
    const recordingRun: ChildProcessRunner = async (input) => {
      if (input.args.includes("migrate")) {
        migrateEnv = input.env;
        const dotenvPath = input.env.DOTENV_CONFIG_PATH;
        dotenvBody = dotenvPath ? readFileSync(dotenvPath, "utf8") : "missing";
        expect(input.cwd).toBe(REPO_ROOT);
      }
      return runner.run(input);
    };
    process.env = proxy as NodeJS.ProcessEnv;
    reads.length = 0;
    let db: ThrowawayPostgres | undefined;
    try {
      db = await startThrowawayPostgres({
        lookup: presentLookup,
        runChild: recordingRun,
        createClient: () => fakePrismaClient(),
        onDirectory: (directory) => {
          owned.push(directory);
        },
      });
      const forbidden = reads.filter((key) =>
        [
          "DATABASE_URL",
          "DIRECT_URL",
          "SHADOW_DATABASE_URL",
          "PGHOST",
          "PGPORT",
          "PGUSER",
          "PGPASSWORD",
          "PGDATABASE",
          "POSTGRES_HOST",
        ].includes(key),
      );
      expect(forbidden).toEqual([]);
      const url = new URL(db.databaseUrl);
      expect(url.hostname).toBe("127.0.0.1");
      expect(url.pathname).toBe("/conference_os_test");
      expect(url.port).not.toBe("5432");
      const start = runner.calls.find(
        (call) => basename(call.command) === "pg_ctl" && call.args.includes("start"),
      );
      expect(start).toBeDefined();
      expect(argAfter(start!.args, "-o")).toContain(`-p ${url.port}`);
      expect(argAfter(start!.args, "-o")).toContain("-h 127.0.0.1");
      expect(argAfter(start!.args, "-o")).not.toContain("0.0.0.0");
      const init = runner.calls.find((call) => basename(call.command) === "initdb");
      expect(init?.args).toEqual(
        expect.arrayContaining(["--auth=trust", "--username=postgres"]),
      );
      expect(init?.env.DATABASE_URL).toBeUndefined();
      expect(init?.env.DIRECT_URL).toBeUndefined();
      expect(JSON.stringify(init?.env)).not.toContain("placeholder");
      expect(migrateEnv?.DATABASE_URL).toBe(db.databaseUrl);
      expect(migrateEnv?.DIRECT_URL).toBeUndefined();
      expect(migrateEnv?.SHADOW_DATABASE_URL).toBeUndefined();
      expect(migrateEnv?.PGHOST).toBeUndefined();
      expect(JSON.stringify(migrateEnv)).not.toContain("placeholder");
      expect(dotenvBody).toBe("");
      await db.stop();
      await db.stop();
      expect(owned.length).toBeGreaterThan(0);
      for (const directory of owned) expect(existsSync(directory)).toBe(false);
      expect(existsSync(foreign)).toBe(true);
      expect(existsSync(runner.dirs[0]!)).toBe(false);
    } finally {
      process.env = original;
      await db?.stop();
      await rm(foreign, { recursive: true, force: true });
    }
  });

  it("throws before connecting when the composed URL is not the throwaway database", async () => {
    const runner = scriptedRunner();
    const foreign = await mkdtemp(join(tmpdir(), "cos-pg-harness-"));
    const owned: string[] = [];
    try {
      await expect(
        startThrowawayPostgres({
          lookup: presentLookup,
          runChild: runner.run,
          composeDatabaseUrl: () => AMBIENT_DATABASE_URL,
          onDirectory: (directory) => {
            owned.push(directory);
          },
          createClient: () => {
            throw new Error("client constructed for a rejected URL");
          },
        }),
      ).rejects.toMatchObject({ phase: "url" });
      expect(runner.calls).toEqual([]);
      expect(owned).toHaveLength(1);
      expect(owned[0]).not.toBe(foreign);
      expect(existsSync(owned[0]!)).toBe(false);
      expect(existsSync(foreign)).toBe(true);
    } finally {
      await rm(foreign, { recursive: true, force: true });
    }
  });

  it("starts two instances concurrently on distinct ports and directories", async () => {
    const runner = scriptedRunner();
    const handles: ThrowawayPostgres[] = [];
    const results = await Promise.allSettled([
      startThrowawayPostgres({
        lookup: presentLookup,
        runChild: runner.run,
        createClient: () => fakePrismaClient(),
        onInstance: (db) => {
          handles.push(db);
        },
      }),
      startThrowawayPostgres({
        lookup: presentLookup,
        runChild: runner.run,
        createClient: () => fakePrismaClient(),
        onInstance: (db) => {
          handles.push(db);
        },
      }),
    ]);
    const cleanups: PromiseSettledResult<void>[] = [];
    try {
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
      const first = results[0]?.status === "fulfilled" ? results[0].value : undefined;
      const second = results[1]?.status === "fulfilled" ? results[1].value : undefined;
      expect(first?.databaseUrl).not.toBe(second?.databaseUrl);
      expect(runner.dirs).toHaveLength(2);
      expect(runner.dirs[0]).not.toBe(runner.dirs[1]);
      expect(new URL(first!.databaseUrl).port).not.toBe(new URL(second!.databaseUrl).port);
      expect(existsSync(runner.dirs[0])).toBe(true);
      expect(existsSync(runner.dirs[1])).toBe(true);
    } finally {
      cleanups.push(...(await Promise.allSettled(handles.map((db) => db.stop()))));
    }
    expect(cleanups.every((result) => result.status === "fulfilled")).toBe(true);
    expect(existsSync(runner.dirs[0])).toBe(false);
    expect(existsSync(runner.dirs[1])).toBe(false);
  });

  it("stops the instance that started when the other concurrent startup fails", async () => {
    const okRunner = scriptedRunner();
    const badRunner = scriptedRunner({ failInitdb: true });
    const handles: ThrowawayPostgres[] = [];
    const results = await Promise.allSettled([
      startThrowawayPostgres({
        lookup: presentLookup,
        runChild: okRunner.run,
        createClient: () => fakePrismaClient(),
        onInstance: (db) => {
          handles.push(db);
        },
      }),
      startThrowawayPostgres({
        lookup: presentLookup,
        runChild: badRunner.run,
        createClient: () => fakePrismaClient(),
        onInstance: (db) => {
          handles.push(db);
        },
      }),
    ]);
    const cleanups = await Promise.allSettled(handles.map((db) => db.stop()));
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(cleanups.every((result) => result.status === "fulfilled")).toBe(true);
    expect(existsSync(okRunner.dirs[0]!)).toBe(false);
    expect(existsSync(badRunner.dirs[0]!)).toBe(false);
  });

  it("retries when the discovered port is taken before bind and stops after 3 attempts", async () => {
    const reserved = [41001, 41002, 41003];
    let reservedIndex = 0;
    const retry = scriptedRunner({ collideTimes: 2 });
    const retried = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: retry.run,
      reservePort: async () => {
        const port = reserved[reservedIndex];
        reservedIndex += 1;
        if (!port) throw new Error("port sequence exhausted");
        return port;
      },
      createClient: () => fakePrismaClient(),
    });
    const startPorts = retry.calls
      .filter((call) => basename(call.command) === "pg_ctl" && call.args.includes("start"))
      .map((call) => /-p (\d+)/.exec(argAfter(call.args, "-o"))?.[1]);
    expect(startPorts).toEqual(["41001", "41002", "41003"]);
    expect(existsSync(retry.dirs[0])).toBe(false);
    expect(existsSync(retry.dirs[1])).toBe(false);
    expect(existsSync(retry.dirs[2])).toBe(true);
    expect(new URL(retried.databaseUrl).port).toBe("41003");
    await retried.stop();
    expect(existsSync(retry.dirs[2])).toBe(false);

    const exhausted = scriptedRunner({ collideTimes: 3 });
    await expect(
      startThrowawayPostgres({
        lookup: presentLookup,
        runChild: exhausted.run,
        createClient: () => fakePrismaClient(),
      }),
    ).rejects.toThrow(/port collision persisted after 3 attempts/);
    expect(
      exhausted.calls.filter(
        (call) => basename(call.command) === "pg_ctl" && call.args.includes("start"),
      ),
    ).toHaveLength(3);
    for (const dir of exhausted.dirs) expect(existsSync(dir)).toBe(false);
  });

  it("uses the injected readiness timeout when the server never becomes ready", async () => {
    const runner = scriptedRunner({ failReadiness: true });
    const started = Date.now();
    let captured: ThrowawayPostgres | undefined;
    await expect(
      startThrowawayPostgres({
        lookup: presentLookup,
        runChild: runner.run,
        readinessTimeoutMs: 40,
        onInstance: (db) => {
          captured = db;
        },
        createClient: () => fakePrismaClient(),
      }),
    ).rejects.toMatchObject({ phase: "readiness" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(runner.calls.some((call) => basename(call.command) === "pg_isready")).toBe(true);
    expect(runner.calls.some((call) => call.args.includes("migrate"))).toBe(false);
    await captured?.stop();
    expect(existsSync(runner.dirs[0])).toBe(false);
  });

  it("uses the injected migrate command and keeps its stderr out of ambient URLs", async () => {
    const reads: string[] = [];
    const original = process.env;
    process.env = new Proxy(original, {
      get(target, prop, receiver) {
        if (typeof prop === "string") reads.push(prop);
        if (prop === "DATABASE_URL") return AMBIENT_DATABASE_URL;
        if (prop === "DIRECT_URL") return AMBIENT_DIRECT_URL;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as NodeJS.ProcessEnv;
    const runner = scriptedRunner({
      failMigrate: true,
      migrateStderr: "P3006 migration exploded",
    });
    reads.length = 0;
    try {
      let captured: ThrowawayPostgres | undefined;
      await expect(
        startThrowawayPostgres({
          lookup: presentLookup,
          runChild: runner.run,
          migrateCommand: ["fail-migrate", "--deploy"],
          onInstance: (db) => {
            captured = db;
          },
          createClient: () => fakePrismaClient(),
        }),
      ).rejects.toThrow(/migration[\s\S]*P3006 migration exploded/);
      const migrate = runner.calls.find((call) => basename(call.command) === "fail-migrate");
      expect(migrate?.args).toEqual(["--deploy"]);
      expect(migrate?.cwd).toBe(REPO_ROOT);
      expect(JSON.stringify(migrate?.env)).not.toContain("placeholder");
      expect(reads).not.toContain("DATABASE_URL");
      expect(reads).not.toContain("DIRECT_URL");
      await captured?.stop();
      expect(existsSync(runner.dirs[0])).toBe(false);
      const stops = runner.calls.filter((call) => call.args.includes("stop"));
      expect(stops.length).toBeGreaterThan(0);
      expect(stops[0]?.args).toEqual(
        expect.arrayContaining(["-m", "fast", "stop"]),
      );
    } finally {
      process.env = original;
    }
  });

  it.each([
    {
      label: "initdb",
      script: { failInitdb: true } satisfies Script,
      phase: "initdb",
      stderr: "initdb exploded",
      stops: false,
    },
    {
      label: "pg_ctl",
      script: { failPgCtl: "pg_ctl exploded" } satisfies Script,
      phase: "pg_ctl",
      stderr: "pg_ctl exploded",
      stops: true,
    },
    {
      label: "database",
      script: { failCreatedb: true } satisfies Script,
      phase: "database",
      stderr: "createdb: database creation failed",
      stops: true,
    },
    {
      label: "client",
      script: {} satisfies Script,
      phase: "client",
      stderr: "client exploded",
      stops: true,
    },
  ])(
    "stop() is safe after a failed $label phase and removes the temporary directory",
    async ({ script, phase, stderr, stops }) => {
      const runner = scriptedRunner(script);
      let captured: ThrowawayPostgres | undefined;
      const error = await startThrowawayPostgres({
        lookup: presentLookup,
        runChild: runner.run,
        onInstance: (db) => {
          captured = db;
        },
        createClient: () => {
          if (phase === "client") throw new Error("client exploded");
          return fakePrismaClient();
        },
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PostgresHarnessError);
      const harnessError = error as PostgresHarnessError;
      expect(harnessError.phase).toBe(phase);
      expect(harnessError.message).toContain(stderr);
      expect(harnessError.message).not.toContain("placeholder");
      expect(captured).toBeDefined();
      await captured!.stop();
      await captured!.stop();
      expect(existsSync(runner.dirs[0])).toBe(false);
      const stopCalls = runner.calls.filter((call) => call.args.includes("stop"));
      expect(stopCalls.length > 0).toBe(stops);
    },
  );

  it("names every missing executable and does not start when binaries are absent", async () => {
    const runner = scriptedRunner();
    await expect(
      startThrowawayPostgres({ lookup: missingLookup, runChild: runner.run }),
    ).rejects.toThrow(
      /Missing PostgreSQL executables: pg_config, initdb, pg_ctl, postgres/,
    );
    expect(runner.calls).toEqual([]);
  });

  it("constructs the primary client and newClient() with the harness URL", async () => {
    const { db, seenUrls, runner } = await startScripted();
    try {
      expect(seenUrls).toEqual([db.databaseUrl]);
      const extra = db.newClient();
      expect(seenUrls).toEqual([db.databaseUrl, db.databaseUrl]);
      await extra.$disconnect();
      expect(db.client).toBeDefined();
    } finally {
      await db.stop();
      expect(existsSync(runner.dirs[0])).toBe(false);
    }
  });

  it("does not pass the temporary directory through pg_ctl -o", async () => {
    const runner = scriptedRunner();
    const db = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
    });
    try {
      const start = runner.calls.find(
        (call) => basename(call.command) === "pg_ctl" && call.args.includes("start"),
      );
      const options = argAfter(start!.args, "-o");
      expect(options).not.toContain(runner.dirs[0]);
      expect(options).toContain(`-p ${new URL(db.databaseUrl).port}`);
      expect(options).toContain("-h 127.0.0.1");
      const conf = readFileSync(join(runner.dirs[0]!, "data", "postgresql.conf"), "utf8");
      expect(conf).toContain("unix_socket_directories = ''");
      expect(conf).toContain(`port = ${new URL(db.databaseUrl).port}`);
    } finally {
      await db.stop();
    }
  });

  it("starts createdb and pg_isready from the lookup, not from initdb's directory", async () => {
    const lookup = ((name: string) => {
      if (name === "createdb") return "/opt/createdb-only/createdb";
      if (name === "pg_isready") return "/opt/isready-only/pg_isready";
      return `/tools/${name}`;
    }) as BinaryLookup;
    const runner = scriptedRunner();
    const db = await startThrowawayPostgres({
      lookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
    });
    try {
      const ready = runner.calls.find((call) => basename(call.command) === "pg_isready");
      const created = runner.calls.find((call) => basename(call.command) === "createdb");
      expect(ready?.command).toBe("/opt/isready-only/pg_isready");
      expect(created?.command).toBe("/opt/createdb-only/createdb");
    } finally {
      await db.stop();
    }
  });

  it("a stop before startup still stops the server that startup creates afterward", async () => {
    const runner = scriptedRunner();
    const db = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
      onInstance: (instance) => {
        void instance.stop();
      },
    });
    expect(existsSync(runner.dirs[0]!)).toBe(true);
    await db.stop();
    expect(existsSync(runner.dirs[0]!)).toBe(false);
    expect(runner.calls.filter((call) => call.args.includes("stop")).length).toBeGreaterThan(0);
  });

  it("keeps the data directory when pg_ctl stop does not confirm shutdown", async () => {
    const runner = scriptedRunner({
      stopQueue: [
        {
          code: 1,
          stdout: "",
          stderr: "pg_ctl: server does not shut down",
          timedOut: false,
        },
      ],
    });
    const db = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
    });
    const dir = runner.dirs[0]!;
    await expect(db.stop()).rejects.toMatchObject({ phase: "cleanup" });
    expect(existsSync(dir)).toBe(true);
    await db.stop();
    expect(existsSync(dir)).toBe(false);
  });

  it("keeps the data directory when pg_ctl stop times out", async () => {
    const runner = scriptedRunner({
      stopQueue: [
        { code: 1, stdout: "", stderr: "pg_ctl: server does not shut down", timedOut: true },
      ],
    });
    const db = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
    });
    const dir = runner.dirs[0]!;
    await expect(db.stop()).rejects.toMatchObject({ phase: "cleanup" });
    expect(existsSync(dir)).toBe(true);
    await db.stop();
    expect(existsSync(dir)).toBe(false);
  });

  it("removes the directory when pg_ctl reports that no server is running", async () => {
    const runner = scriptedRunner({
      stopQueue: [
        { code: 1, stdout: "", stderr: "pg_ctl: no server running", timedOut: false },
      ],
    });
    const db = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
    });
    const dir = runner.dirs[0]!;
    await db.stop();
    expect(existsSync(dir)).toBe(false);
  });

  it("does not let PGSSLMODE turn TLS on for the harness pool", () => {
    const previous = process.env.PGSSLMODE;
    process.env.PGSSLMODE = "require";
    try {
      const databaseUrl = "postgresql://postgres@127.0.0.1:9/conference_os_test";
      const client = new pg.Client(harnessPgPoolConfig(databaseUrl));
      expect(client.ssl).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.PGSSLMODE;
      else process.env.PGSSLMODE = previous;
    }
  });

  it("retries removal of the same directory when the first removal fails", async () => {
    const runner = scriptedRunner();
    let failRemoval = true;
    const db = await startThrowawayPostgres({
      lookup: presentLookup,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
      removeDirectory: async (directory) => {
        if (failRemoval) {
          failRemoval = false;
          throw new Error(`rm busy: ${directory}`);
        }
        await rm(directory, { recursive: true, force: true });
      },
    });
    const dir = runner.dirs[0]!;
    await expect(db.stop()).rejects.toMatchObject({ phase: "cleanup" });
    expect(existsSync(dir)).toBe(true);
    await db.stop();
    expect(existsSync(dir)).toBe(false);
  });
});

describe("runConcurrentTransactions", () => {
  function fakeDb() {
    const events: string[] = [];
    let next = 0;
    const db = {
      databaseUrl: "postgresql://postgres@127.0.0.1:9/conference_os_test",
      client: fakePrismaClient(),
      newClient() {
        next += 1;
        const id = next;
        return {
          async $disconnect() {
            events.push(`disconnect ${id}`);
          },
          async $transaction(
            fn: (tx: { id: number }) => Promise<unknown>,
            _options?: unknown,
          ) {
            events.push(`begin ${id}`);
            try {
              const result = await fn({ id });
              events.push(`commit ${id}`);
              return result;
            } catch (error) {
              events.push(`rollback ${id}`);
              throw error;
            }
          },
        } as unknown as PrismaClient;
      },
      async stop() {
        events.push("stop");
      },
    } satisfies ThrowawayPostgres;
    return { db, events };
  }

  it("releases the barrier only after every worker has arrived", async () => {
    const { db } = fakeDb();
    let releaseSecond: () => void = () => undefined;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let firstPassed = false;
    const done = runConcurrentTransactions(db, 2, async (tx, waitAtBarrier) => {
      const id = (tx as unknown as { id: number }).id;
      // Hold worker 2 before the barrier so an early release is visible
      // on worker 1 without depending on microtask order.
      if (id !== 1) await secondGate;
      await waitAtBarrier();
      if (id === 1) firstPassed = true;
      return id;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(firstPassed).toBe(false);
    releaseSecond();
    expect(await done).toEqual([1, 2]);
  });

  it("rolls back every transaction when a worker throws", async () => {
    const { db, events } = fakeDb();
    let releaseSecond: () => void = () => undefined;
    const secondReady = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    await expect(
      runConcurrentTransactions(db, 2, async (tx, waitAtBarrier) => {
        const id = (tx as unknown as { id: number }).id;
        if (id === 1) {
          releaseSecond();
          throw new Error("worker boom");
        }
        await secondReady;
        await waitAtBarrier();
        return "should-not-commit";
      }),
    ).rejects.toThrow(/worker boom/);
    expect(events).toContain("rollback 1");
    expect(events).toContain("rollback 2");
    expect(events).not.toContain("commit 1");
    expect(events).not.toContain("commit 2");
  });

  it("rejects every waiter when the barrier times out", async () => {
    const { db, events } = fakeDb();
    await expect(
      runConcurrentTransactions(
        db,
        2,
        async () => new Promise<void>(() => undefined),
        { barrierTimeoutMs: 30 },
      ),
    ).rejects.toThrow(/timed out/);
    expect(events.filter((event) => event.startsWith("rollback"))).toHaveLength(2);
    expect(events.some((event) => event.startsWith("commit"))).toBe(false);
  });

  it("rejects a non-positive count", async () => {
    const { db } = fakeDb();
    await expect(runConcurrentTransactions(db, 0, async () => 1)).rejects.toThrow(/positive integer/);
  });

  it("does not open the barrier when one worker waits twice", async () => {
    const { db } = fakeDb();
    let peerArrived = false;
    let openedBeforePeer = false;
    const done = runConcurrentTransactions(
      db,
      2,
      async (tx, waitAtBarrier) => {
        const id = (tx as unknown as { id: number }).id;
        if (id === 1) {
          const first = waitAtBarrier();
          await waitAtBarrier();
          openedBeforePeer = !peerArrived;
          await first;
          return id;
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
        peerArrived = true;
        await waitAtBarrier();
        return id;
      },
      { barrierTimeoutMs: 1_000 },
    );
    expect(await done).toEqual([1, 2]);
    expect(openedBeforePeer).toBe(false);
  });

  it("rolls back a waiting worker when another transaction never starts", async () => {
    const events: string[] = [];
    let next = 0;
    const db = {
      databaseUrl: "postgresql://postgres@127.0.0.1:9/conference_os_test",
      client: fakePrismaClient(),
      newClient() {
        next += 1;
        const id = next;
        return {
          async $disconnect() {
            events.push(`disconnect ${id}`);
          },
          async $transaction(fn: (tx: { id: number }) => Promise<unknown>) {
            events.push(`begin ${id}`);
            if (id === 2) {
              events.push(`reject-start ${id}`);
              throw new Error("cannot start transaction");
            }
            try {
              const result = await fn({ id });
              events.push(`commit ${id}`);
              return result;
            } catch (error) {
              events.push(`rollback ${id}`);
              throw error;
            }
          },
        } as unknown as PrismaClient;
      },
      async stop() {
        events.push("stop");
      },
    } satisfies ThrowawayPostgres;
    const started = Date.now();
    await expect(
      runConcurrentTransactions(
        db,
        2,
        async (_tx, waitAtBarrier) => {
          await waitAtBarrier();
          return "ok";
        },
        { barrierTimeoutMs: 5_000 },
      ),
    ).rejects.toThrow(/cannot start transaction/);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(events).toContain("rollback 1");
    expect(events).not.toContain("commit 1");
    expect(events.indexOf("disconnect 1")).toBeGreaterThan(events.indexOf("rollback 1"));
  });
});

type RecordedSuite = {
  name: string;
  skipped: boolean;
  tests: { name: string; skipped: boolean; fn: () => void | Promise<void> }[];
  beforeAll?: () => void | Promise<void>;
  afterAll?: () => void | Promise<void>;
};

function recordingRegistrar() {
  const suites: RecordedSuite[] = [];
  const api: PostgresSuiteRegistrar = {
    describe(name, fn) {
      const suite: RecordedSuite = { name, skipped: false, tests: [] };
      suites.push(suite);
      const previous = current;
      current = suite;
      fn();
      current = previous;
    },
    describeSkip(name, fn) {
      const suite: RecordedSuite = { name, skipped: true, tests: [] };
      suites.push(suite);
      const previous = current;
      current = suite;
      fn();
      current = previous;
    },
    it(name, fn) {
      current.tests.push({ name, skipped: false, fn });
    },
    itSkip(name, fn) {
      current.tests.push({ name, skipped: true, fn });
    },
    beforeAll(fn) {
      current.beforeAll = fn;
    },
    afterAll(fn) {
      current.afterAll = fn;
    },
  };
  let current: RecordedSuite = { name: "", skipped: false, tests: [] };
  return { api, suites };
}

describe("describeWithPostgres", () => {
  function register(
    lookup: BinaryLookup,
    env: { COS_REQUIRE_POSTGRES?: string } | undefined,
    user: (getDb: () => ThrowawayPostgres) => void = () => undefined,
  ) {
    const recorded = recordingRegistrar();
    let userCalls = 0;
    describeWithPostgres(
      "suite",
      (getDb) => {
        userCalls += 1;
        user(getDb);
      },
      { lookup, registrar: recorded.api, ...(env ? { env } : {}) },
    );
    return { recorded, userCalls };
  }

  it("runs when binaries exist, whether or not COS_REQUIRE_POSTGRES is 1", () => {
    for (const env of [undefined, { COS_REQUIRE_POSTGRES: "1" }]) {
      let sawEarlyGetDb = false;
      const { recorded, userCalls } = register(presentLookup, env, (getDb) => {
        expect(() => getDb()).toThrow(/before the PostgreSQL harness finished starting/);
        sawEarlyGetDb = true;
      });
      expect(userCalls).toBe(1);
      expect(sawEarlyGetDb).toBe(true);
      expect(recorded.suites).toHaveLength(1);
      expect(recorded.suites[0]?.skipped).toBe(false);
      expect(recorded.suites[0]?.beforeAll).toBeTypeOf("function");
      expect(recorded.suites[0]?.afterAll).toBeTypeOf("function");
      expect(recorded.suites[0]?.tests.filter((test) => test.skipped)).toHaveLength(0);
    }
  });

  it("skips with a reason and never calls the suite when binaries are missing", () => {
    const { recorded, userCalls } = register(missingLookup, {});
    expect(userCalls).toBe(0);
    expect(recorded.suites).toHaveLength(1);
    expect(recorded.suites[0]?.skipped).toBe(true);
    expect(recorded.suites[0]?.name).toContain("pg_config");
    expect(recorded.suites[0]?.name).toContain("initdb");
    expect(recorded.suites[0]?.name).toContain("pg_ctl");
    expect(recorded.suites[0]?.name).toContain("postgres");
    expect(recorded.suites[0]?.name).toContain("pg_isready");
    expect(recorded.suites[0]?.name).toContain("createdb");
    expect(recorded.suites[0]?.beforeAll).toBeUndefined();
    expect(recorded.suites[0]?.tests).toHaveLength(1);
    expect(recorded.suites[0]?.tests[0]?.skipped).toBe(true);
    expect(recorded.suites[0]?.tests[0]?.name).toContain("pg_config");
    expect(recorded.suites[0]?.tests[0]?.name).toContain("initdb");
    expect(recorded.suites[0]?.tests[0]?.name).toContain("pg_ctl");
    expect(recorded.suites[0]?.tests[0]?.name).toContain("postgres");
    expect(recorded.suites[0]?.tests[0]?.name).toContain("pg_isready");
    expect(recorded.suites[0]?.tests[0]?.name).toContain("createdb");
  });

  it("skips when only createdb or pg_isready is missing", () => {
    const lookup = ((name: string) =>
      name === "createdb" || name === "pg_isready" ? null : join(BIN_DIR, name)) as BinaryLookup;
    const skipped = register(lookup, {});
    expect(skipped.userCalls).toBe(0);
    expect(skipped.recorded.suites).toHaveLength(1);
    expect(skipped.recorded.suites[0]?.skipped).toBe(true);
    expect(skipped.recorded.suites[0]?.tests).toHaveLength(1);
    expect(skipped.recorded.suites[0]?.tests[0]?.name).toContain("createdb");
    expect(skipped.recorded.suites[0]?.tests[0]?.name).toContain("pg_isready");
    const required = register(lookup, { COS_REQUIRE_POSTGRES: "1" });
    expect(required.userCalls).toBe(0);
    expect(required.recorded.suites[0]?.skipped).toBe(false);
    expect(required.recorded.suites[0]?.tests).toHaveLength(1);
    expect(() => required.recorded.suites[0]?.tests[0]?.fn()).toThrow(/createdb/);
    expect(() => required.recorded.suites[0]?.tests[0]?.fn()).toThrow(/pg_isready/);
  });

  it("fails with one test naming each missing executable when COS_REQUIRE_POSTGRES=1", () => {
    const { recorded, userCalls } = register(missingLookup, {
      COS_REQUIRE_POSTGRES: "1",
    });
    expect(userCalls).toBe(0);
    expect(recorded.suites).toHaveLength(1);
    expect(recorded.suites[0]?.skipped).toBe(false);
    expect(recorded.suites[0]?.tests).toHaveLength(1);
    expect(recorded.suites[0]?.tests[0]?.skipped).toBe(false);
    expect(recorded.suites[0]?.tests.filter((test) => test.skipped)).toHaveLength(0);
    expect(() => recorded.suites[0]?.tests[0]?.fn()).toThrow(
      /Missing PostgreSQL executables: pg_config, initdb, pg_ctl, postgres/,
    );
  });

  it("does not treat a truthy non-1 value as required", () => {
    const { recorded, userCalls } = register(missingLookup, {
      COS_REQUIRE_POSTGRES: "true",
    });
    expect(userCalls).toBe(0);
    expect(recorded.suites[0]?.skipped).toBe(true);
  });

  it("reads COS_REQUIRE_POSTGRES when the suite is registered", () => {
    const previous = process.env.COS_REQUIRE_POSTGRES;
    delete process.env.COS_REQUIRE_POSTGRES;
    try {
      const recorded = recordingRegistrar();
      describeWithPostgres("from-process-env", () => undefined, {
        lookup: missingLookup,
        registrar: recorded.api,
      });
      process.env.COS_REQUIRE_POSTGRES = "1";
      expect(recorded.suites[0]?.skipped).toBe(true);
      const required = recordingRegistrar();
      process.env.COS_REQUIRE_POSTGRES = "1";
      describeWithPostgres("required-at-registration", () => undefined, {
        lookup: missingLookup,
        registrar: required.api,
      });
      delete process.env.COS_REQUIRE_POSTGRES;
      expect(required.suites[0]?.skipped).toBe(false);
      expect(() => required.suites[0]?.tests[0]?.fn()).toThrow(/pg_config/);
    } finally {
      if (previous === undefined) delete process.env.COS_REQUIRE_POSTGRES;
      else process.env.COS_REQUIRE_POSTGRES = previous;
    }
  });

  it("names only the executables the lookup reported missing", () => {
    const lookup: BinaryLookup = (name: BinaryName) =>
      name === "postgres" ? null : join(BIN_DIR, name);
    const { recorded } = register(lookup, { COS_REQUIRE_POSTGRES: "1" });
    expect(() => recorded.suites[0]?.tests[0]?.fn()).toThrow(
      /Missing PostgreSQL executables: postgres$/,
    );
  });

  it("starts exactly one harness in beforeAll and stops it in afterAll", async () => {
    const runner = scriptedRunner();
    const recorded = recordingRegistrar();
    let getDb: (() => ThrowawayPostgres) | undefined;
    describeWithPostgres(
      "booted",
      (access) => {
        expect(() => access()).toThrow(/finished starting/);
        getDb = access;
      },
      {
        lookup: presentLookup,
        registrar: recorded.api,
        runChild: runner.run,
        createClient: () => fakePrismaClient(),
      },
    );
    expect(recorded.suites[0]?.beforeAll).toBeTypeOf("function");
    await recorded.suites[0]?.beforeAll?.();
    const db = getDb?.();
    expect(db?.databaseUrl).toMatch(/^postgresql:\/\/postgres@127\.0\.0\.1:\d+\/conference_os_test$/);
    expect(runner.dirs).toHaveLength(1);
    await recorded.suites[0]?.afterAll?.();
    expect(existsSync(runner.dirs[0])).toBe(false);
    const starts = runner.calls.filter(
      (call) => basename(call.command) === "pg_ctl" && call.args.includes("start"),
    );
    expect(starts).toHaveLength(1);
  });

  it("runs required startup and cleanup without setsid when PostgreSQL binaries exist", async () => {
    const attempts: Array<{ command: string; args: string[] }> = [];
    const commands: Array<{
      command: string;
      args: string[];
      timeout: number | undefined;
    }> = [];
    const exec = ((
      command: string,
      args: string[],
      options: { timeout?: number },
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      attempts.push({ command, args });
      if (command === "setsid") {
        const error = Object.assign(new Error("spawn setsid ENOENT"), { code: "ENOENT" });
        callback(error, "", "");
      } else {
        commands.push({ command, args, timeout: options.timeout });
        callback(null, "", "");
      }
      return undefined;
    }) as unknown as typeof ExecFile;
    const recorded = recordingRegistrar();

    describeWithPostgres("portable-required", () => undefined, {
      lookup: presentLookup,
      env: { COS_REQUIRE_POSTGRES: "1" },
      registrar: recorded.api,
      runChild: createSetsidPostgresRunner(exec),
      createClient: () => fakePrismaClient(),
    });

    expect(recorded.suites[0]?.skipped).toBe(false);
    await recorded.suites[0]?.beforeAll?.();
    await recorded.suites[0]?.afterAll?.();
    expect(attempts.filter(({ command }) => command === "setsid")).toEqual([
      {
        command: "setsid",
        args: expect.arrayContaining([join(BIN_DIR, "pg_ctl"), "start"]),
      },
    ]);
    expect(commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: join(BIN_DIR, "initdb"), timeout: 60_000 }),
        expect.objectContaining({
          command: join(BIN_DIR, "pg_ctl"),
          args: expect.arrayContaining(["start"]),
          timeout: 60_000,
        }),
        expect.objectContaining({
          command: join(BIN_DIR, "pg_ctl"),
          args: expect.arrayContaining(["stop"]),
          timeout: 30_000,
        }),
      ]),
    );
  });

  it("leaves no directory when beforeAll's startup fails", async () => {
    const runner = scriptedRunner({ failInitdb: true });
    const recorded = recordingRegistrar();
    describeWithPostgres("broken", () => undefined, {
      lookup: presentLookup,
      registrar: recorded.api,
      runChild: runner.run,
      createClient: () => fakePrismaClient(),
    });
    await expect(recorded.suites[0]?.beforeAll?.()).rejects.toMatchObject({ phase: "initdb" });
    await recorded.suites[0]?.afterAll?.();
    expect(existsSync(runner.dirs[0])).toBe(false);
  });
});

describe("bounded production-worker observation", () => {
  it("times out a missed SQL observation with its diagnostic and disconnects the worker", async () => {
    let disconnected = false;
    const client = { $disconnect: async () => { disconnected = true; } } as unknown as PrismaClient;
    const db = { newClient: () => client } as ThrowawayPostgres;
    let probes = 0;
    await expect(withPostgresClient(db, async () => {
      await waitForPostgresCondition("assignment write never reached row lock", async () => {
        probes += 1;
        return false;
      }, { timeoutMs: 40, intervalMs: 10 });
    })).rejects.toThrow("PostgreSQL observation timed out after 40ms: assignment write never reached row lock");
    expect(disconnected).toBe(true);
    expect(probes).toBeGreaterThan(0);
    expect(probes).toBeLessThanOrEqual(5); // Delay, not a tight loop.
    const stoppedAt = probes;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(probes).toBe(stoppedAt);
  });

  it("bounds a probe that never settles and aborts all observers", async () => {
    const controller = new AbortController();
    const waiters = [1, 2].map(() => waitForPostgresCondition("released lock", async () => false,
      { timeoutMs: 1_000, signal: controller.signal }));
    controller.abort();
    const results = await Promise.allSettled(waiters);
    expect(results).toEqual([
      { status: "rejected", reason: new Error("PostgreSQL observation aborted: released lock") },
      { status: "rejected", reason: new Error("PostgreSQL observation aborted: released lock") },
    ]);
    await expect(waitForPostgresCondition("stuck probe", () => new Promise(() => undefined),
      { timeoutMs: 20 })).rejects.toThrow("PostgreSQL observation timed out after 20ms: stuck probe");
  });

  it("disconnects each action immediately on success or failure", async () => {
    const events: string[] = [];
    let id = 0;
    const db = { newClient: () => {
      const worker = ++id;
      return { $disconnect: async () => { events.push(`disconnect ${worker}`); } };
    } } as unknown as ThrowawayPostgres;
    expect(await withPostgresClient(db, async () => "saved")).toBe("saved");
    expect(events).toEqual(["disconnect 1"]);
    await expect(withPostgresClient(db, async () => { throw new Error("action failed"); }))
      .rejects.toThrow("action failed");
    expect(events).toEqual(["disconnect 1", "disconnect 2"]);
  });
});
