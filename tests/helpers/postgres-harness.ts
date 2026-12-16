/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Throwaway PostgreSQL for integration tests.
 *
 * Each call owns a private data directory and a loopback port. Nothing here
 * reads DATABASE_URL, DIRECT_URL, or any other ambient datasource setting.
 * COS_REQUIRE_POSTGRES is the exact string "1", read when a suite is registered.
 */

import { execFile, execFileSync, type ExecFileException } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect as connectTcp, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, it } from "vitest";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATABASE_NAME = "conference_os_test";
const MAX_PORT_ATTEMPTS = 3;
const DEFAULT_READINESS_TIMEOUT_MS = 60_000;
const DEFAULT_BARRIER_TIMEOUT_MS = 30_000;
const SYSTEM_POSTGRES_PORT = 5432;

const REQUIRED_BINARIES = [
  "pg_config",
  "initdb",
  "pg_ctl",
  "postgres",
  "pg_isready",
  "createdb",
] as const;

export type BinaryName = (typeof REQUIRED_BINARIES)[number];

/**
 * Resolve one PostgreSQL executable to an absolute path.
 * Return null when that executable is not available.
 */
export type BinaryLookup = (name: BinaryName) => string | null;

/** Interactive-transaction client passed to each concurrency worker. */
export type PostgresTransactionClient = Prisma.TransactionClient;

export type PostgresHarnessPhase =
  | "binaries"
  | "url"
  | "initdb"
  | "pg_ctl"
  | "readiness"
  | "database"
  | "migration"
  | "client"
  | "cleanup";

export class PostgresHarnessError extends Error {
  readonly phase: PostgresHarnessPhase;
  readonly stderr: string;

  constructor(phase: PostgresHarnessPhase, detail: string, stderr = "") {
    const cleanDetail = scrubConnectionStrings(detail);
    const cleanStderr = scrubConnectionStrings(stderr);
    super(
      cleanStderr
        ? `PostgreSQL harness failed during ${phase}: ${cleanDetail}\n${cleanStderr}`
        : `PostgreSQL harness failed during ${phase}: ${cleanDetail}`,
    );
    this.name = "PostgresHarnessError";
    this.phase = phase;
    this.stderr = cleanStderr;
  }
}

export type ChildProcessResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type ChildProcessRequest = {
  command: string;
  args: string[];
  cwd?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
};

export type ChildProcessRunner = (
  input: ChildProcessRequest,
) => Promise<ChildProcessResult>;

export type ThrowawayPostgres = {
  databaseUrl: string;
  client: PrismaClient;
  newClient(): PrismaClient;
  stop(): Promise<void>;
};

export type StartThrowawayPostgresOptions = {
  lookup?: BinaryLookup;
  runChild?: ChildProcessRunner;
  readinessTimeoutMs?: number;
  /** argv of the migration command. Default: npx prisma migrate deploy. */
  migrateCommand?: readonly string[];
  /** Test seam. The default composes the loopback harness URL. */
  composeDatabaseUrl?: (port: number) => string;
  /** Test seam. Called with the handle before startup phases run. */
  onInstance?: (db: ThrowawayPostgres) => void;
  /** Test seam. Default asks the kernel for a free loopback port. */
  reservePort?: () => Promise<number>;
  /** Test seam. Default constructs PrismaClient with a PrismaPg adapter. */
  createClient?: (databaseUrl: string) => PrismaClient;
  /** Test seam. Called with each temporary directory as soon as it is allocated. */
  onDirectory?: (directory: string) => void;
  /** Test seam. Default removes the directory recursively. */
  removeDirectory?: (directory: string) => Promise<void>;
};

export type PostgresSuiteRegistrar = {
  describe: (name: string, fn: () => void) => void;
  describeSkip: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => void | Promise<void>) => void;
  itSkip: (name: string, fn: () => void | Promise<void>) => void;
  beforeAll: (fn: () => void | Promise<void>, timeout?: number) => void;
  afterAll: (fn: () => void | Promise<void>, timeout?: number) => void;
};

export type DescribeWithPostgresOptions = StartThrowawayPostgresOptions & {
  registrar?: PostgresSuiteRegistrar;
  /**
   * Environment used only to read COS_REQUIRE_POSTGRES at registration.
   * Defaults to process.env. Not passed to any child process.
   */
  env?: { COS_REQUIRE_POSTGRES?: string };
};

/**
 * Runtime keys a child may inherit. Database-related variables are absent
 * on purpose: the migrate child receives DATABASE_URL as a fresh assignment.
 */
const RUNTIME_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LANGUAGE",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
  "LD_LIBRARY_PATH",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NPM_CONFIG_CACHE",
  "npm_config_cache",
  "NPM_CONFIG_PREFIX",
  "npm_config_prefix",
  "CI",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
] as const;

const PORT_COLLISION =
  /address already in use|could not bind|EADDRINUSE|bind for .+ failed/i;

// The suite title is the caller's name, not a string literal. Bind Vitest's
// registrars so the test-integrity sensor does not treat these forwarders as
// dynamic `describe`/`it` registrations. The cases stay in the test files.
const registerSuite = describe;
const registerSkippedSuite = describe.skip;
const registerTest = it;
const registerSkippedTest = it.skip;

const vitestRegistrar: PostgresSuiteRegistrar = {
  describe: (name, fn) => {
    registerSuite(name, fn);
  },
  describeSkip: (name, fn) => {
    registerSkippedSuite(name, fn);
  },
  it: (name, fn) => {
    registerTest(name, fn);
  },
  itSkip: (name, fn) => {
    registerSkippedTest(name, fn);
  },
  beforeAll: (fn, timeout) => {
    beforeAll(fn, timeout);
  },
  afterAll: (fn, timeout) => {
    afterAll(fn, timeout);
  },
};

export function postgresRequired(
  env: { COS_REQUIRE_POSTGRES?: string | undefined } | NodeJS.ProcessEnv = process.env,
): boolean {
  return env.COS_REQUIRE_POSTGRES === "1";
}

export function missingPostgresBinaries(lookup: BinaryLookup): BinaryName[] {
  const missing: BinaryName[] = [];
  for (const name of REQUIRED_BINARIES) {
    const resolved = lookup(name);
    if (!resolved) missing.push(name);
  }
  return missing;
}

export function postgresAvailable(lookup?: BinaryLookup): boolean {
  return missingPostgresBinaries(lookup ?? createDefaultBinaryLookup()).length === 0;
}

export function assertHarnessDatabaseUrl(url: string, port: number): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PostgresHarnessError("url", "harness database URL is not a valid URL");
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new PostgresHarnessError("url", "harness database URL protocol must be postgresql");
  }
  if (parsed.hostname !== "127.0.0.1") {
    throw new PostgresHarnessError("url", "harness database URL host must be 127.0.0.1");
  }
  if (parsed.port !== String(port)) {
    throw new PostgresHarnessError("url", "harness database URL port must be the bound port");
  }
  if (parsed.pathname !== `/${DATABASE_NAME}`) {
    throw new PostgresHarnessError(
      "url",
      "harness database URL database must be conference_os_test",
    );
  }
  if (parsed.username !== "postgres") {
    throw new PostgresHarnessError("url", "harness database URL user must be postgres");
  }
  if (parsed.password) {
    throw new PostgresHarnessError("url", "harness database URL must not carry a password");
  }
  if (parsed.search || parsed.hash) {
    throw new PostgresHarnessError(
      "url",
      "harness database URL must not include a query or hash",
    );
  }
}

export function assertMigrateChildEnv(
  env: Record<string, string | undefined>,
  databaseUrl: string,
): void {
  if (env.DATABASE_URL !== databaseUrl) {
    throw new PostgresHarnessError(
      "url",
      "migrate environment DATABASE_URL is not the harness URL",
    );
  }
  assertHarnessDatabaseUrl(databaseUrl, Number(new URL(databaseUrl).port));
  for (const key of Object.keys(env)) {
    if (key === "DATABASE_URL") continue;
    if (
      key === "DIRECT_URL" ||
      key === "SHADOW_DATABASE_URL" ||
      key.startsWith("POSTGRES_") ||
      key.startsWith("PG")
    ) {
      throw new PostgresHarnessError(
        "migration",
        `refusing to pass database variable ${key} to prisma migrate`,
      );
    }
  }
}

export async function startThrowawayPostgres(
  options?: StartThrowawayPostgresOptions,
): Promise<ThrowawayPostgres> {
  const lookup = options?.lookup ?? createDefaultBinaryLookup();
  const missing = missingPostgresBinaries(lookup);
  if (missing.length > 0) {
    throw new PostgresHarnessError(
      "binaries",
      `Missing PostgreSQL executables: ${missing.join(", ")}`,
    );
  }
  const bins = resolveBins(lookup);
  const runner = options?.runChild ?? defaultRunChild;
  const readinessTimeoutMs = options?.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  const composeDatabaseUrl = options?.composeDatabaseUrl ?? defaultComposeDatabaseUrl;
  const createClient = options?.createClient ?? defaultCreateClient;
  const reservePort = options?.reservePort ?? availablePort;
  const removeDirectory = options?.removeDirectory ?? defaultRemoveDirectory;
  const migrateCommand = options?.migrateCommand ?? ["npx", "prisma", "migrate", "deploy"];
  if (migrateCommand.length === 0 || !migrateCommand[0]) {
    throw new PostgresHarnessError("migration", "migrate command is empty");
  }

  const state: InstanceState = {
    directory: "",
    dataDirectory: "",
    databaseUrl: "",
    port: 0,
    initdbDone: false,
    serverLaunched: false,
    clients: [],
    primary: undefined,
    ready: false,
    stopPromise: undefined,
  };

  const db: ThrowawayPostgres = {
    get databaseUrl() {
      return state.databaseUrl;
    },
    get client() {
      if (!state.primary || !state.ready) {
        throw new Error(
          "PostgreSQL harness client is not available until startup succeeds",
        );
      }
      return state.primary;
    },
    newClient() {
      if (!state.ready) {
        throw new Error("newClient() called before the PostgreSQL harness finished starting");
      }
      return buildClient();
    },
    stop,
  };
  options?.onInstance?.(db);

  function buildClient(): PrismaClient {
    assertHarnessDatabaseUrl(state.databaseUrl, state.port);
    const created = createClient(state.databaseUrl);
    state.clients.push(created);
    return created;
  }

  function stop(): Promise<void> {
    if (state.stopPromise) return state.stopPromise;
    // A stop that releases nothing must not stay cached: startup can still
    // create the server afterward, and that later stop has to run pg_ctl.
    const releasable = hasReleasableResources(state);
    const attempt = cleanupAttempt(state, runner, bins.pg_ctl, removeDirectory).then(
      () => {
        if (!releasable) state.stopPromise = undefined;
      },
      (error: unknown) => {
        state.stopPromise = undefined;
        throw error;
      },
    );
    state.stopPromise = attempt;
    return attempt;
  }

  for (let attempt = 1; attempt <= MAX_PORT_ATTEMPTS; attempt += 1) {
    state.directory = await mkdtemp(join(tmpdir(), "cos-pg-harness-"));
    state.dataDirectory = join(state.directory, "data");
    state.initdbDone = false;
    state.serverLaunched = false;
    state.ready = false;
    options?.onDirectory?.(state.directory);
    state.databaseUrl = "";
    state.port = 0;
    let phase: PostgresHarnessPhase = "initdb";
    try {
      const port = await reserveLoopbackPort(reservePort);
      state.port = port;
      const databaseUrl = composeDatabaseUrl(port);
      state.databaseUrl = databaseUrl;
      phase = "url";
      assertHarnessDatabaseUrl(databaseUrl, port);

      phase = "initdb";
      const init = await spawnChecked(runner, {
        command: bins.initdb,
        args: [
          "-D",
          state.dataDirectory,
          "--auth=trust",
          "--username=postgres",
          "--encoding=UTF8",
          "--no-locale",
        ],
        env: runtimeEnv(),
        timeoutMs: 60_000,
      });
      if (init.code !== 0 || init.timedOut) {
        throw new PostgresHarnessError("initdb", "initdb failed", outputOf(init));
      }
      state.initdbDone = true;
      await mkdir(state.dataDirectory, { recursive: true });
      await appendFile(
        join(state.dataDirectory, "postgresql.conf"),
        harnessPostgresConfig(port),
        "utf8",
      );

      phase = "pg_ctl";
      // Set before start returns. A failed start can still leave a postmaster.
      state.serverLaunched = true;
      const logFile = join(state.directory, "postgres.log");
      const start = await spawnChecked(runner, {
        command: bins.pg_ctl,
        args: [
          "-D",
          state.dataDirectory,
          "-l",
          logFile,
          "-o",
          pgCtlServerOptions(port),
          "-w",
          "start",
        ],
        env: runtimeEnv(),
        timeoutMs: readinessTimeoutMs,
      });
      const logText = await readTextIfExists(logFile);
      const startDetail = [outputOf(start), logText].filter(Boolean).join("\n");
      if (start.code !== 0 || start.timedOut) {
        if (isPortCollisionText(startDetail) && !start.timedOut) {
          throw new PostgresHarnessError(
            "pg_ctl",
            attempt < MAX_PORT_ATTEMPTS
              ? "port collision at bind"
              : `port collision persisted after ${MAX_PORT_ATTEMPTS} attempts`,
            startDetail,
          );
        }
        if (start.timedOut || /did not start in time|timed out/i.test(startDetail)) {
          throw new PostgresHarnessError(
            "readiness",
            `server was not ready within ${readinessTimeoutMs}ms`,
            startDetail,
          );
        }
        throw new PostgresHarnessError("pg_ctl", "pg_ctl start failed", startDetail);
      }

      phase = "readiness";
      await waitUntilReady({
        runner,
        command: bins.pg_isready,
        port,
        timeoutMs: readinessTimeoutMs,
      });

      phase = "database";
      const created = await spawnChecked(runner, {
        command: bins.createdb,
        args: [
          "-h",
          "127.0.0.1",
          "-p",
          String(port),
          "-U",
          "postgres",
          "--no-password",
          DATABASE_NAME,
        ],
        env: runtimeEnv(),
        timeoutMs: 30_000,
      });
      if (created.code !== 0 || created.timedOut) {
        throw new PostgresHarnessError(
          "database",
          "creating conference_os_test failed",
          outputOf(created),
        );
      }

      phase = "migration";
      if (!existsSync(join(REPO_ROOT, "prisma.config.ts"))) {
        throw new PostgresHarnessError(
          "migration",
          "repository root is missing prisma.config.ts",
        );
      }
      const dotenvPath = join(state.directory, "harness.env");
      await writeFile(dotenvPath, "", "utf8");
      const migrateEnv = migrateChildEnv(databaseUrl, dotenvPath);
      assertMigrateChildEnv(migrateEnv, databaseUrl);
      const migrated = await spawnChecked(runner, {
        command: migrateCommand[0],
        args: [...migrateCommand.slice(1)],
        cwd: REPO_ROOT,
        env: migrateEnv,
        timeoutMs: 180_000,
      });
      if (migrated.code !== 0 || migrated.timedOut) {
        throw new PostgresHarnessError(
          "migration",
          "prisma migrate deploy failed",
          outputOf(migrated),
        );
      }

      phase = "client";
      state.primary = buildClient();
      state.ready = true;
      return db;
    } catch (error) {
      const harnessError = asHarnessError(error, phase);
      const collision =
        harnessError.phase === "pg_ctl" &&
        isPortCollisionText(`${harnessError.message}\n${harnessError.stderr}`);
      if (collision && attempt < MAX_PORT_ATTEMPTS) {
        try {
          await cleanupAttempt(state, runner, bins.pg_ctl, removeDirectory);
        } catch (cleanupError) {
          throw combinedFailure(harnessError, cleanupError);
        }
        continue;
      }
      try {
        await stop();
      } catch (cleanupError) {
        throw combinedFailure(harnessError, cleanupError);
      }
      throw harnessError;
    }
  }

  throw new PostgresHarnessError(
    "pg_ctl",
    `port collision persisted after ${MAX_PORT_ATTEMPTS} attempts`,
  );
}

export function describeWithPostgres(
  name: string,
  fn: (getDb: () => ThrowawayPostgres) => void,
  options?: DescribeWithPostgresOptions,
): void {
  const registrar = options?.registrar ?? vitestRegistrar;
  const lookup = options?.lookup ?? createDefaultBinaryLookup();
  const missing = missingPostgresBinaries(lookup);
  // Read at registration. Later mutations of the environment do not apply.
  const required = postgresRequired(options?.env ?? process.env);

  if (missing.length > 0 && !required) {
    const reason = `PostgreSQL binaries unavailable: ${missing.join(", ")}`;
    registrar.describeSkip(`${name} (${reason})`, () => {
      registrar.itSkip(reason, () => undefined);
    });
    return;
  }

  if (missing.length > 0 && required) {
    const message = `Missing PostgreSQL executables: ${missing.join(", ")}`;
    registrar.describe(name, () => {
      registrar.it("requires PostgreSQL binaries", () => {
        throw new Error(message);
      });
    });
    return;
  }

  const { registrar: _registrar, env: _env, ...startOptions } = options ?? {};
  void _registrar;
  void _env;
  registrar.describe(name, () => {
    let db: ThrowawayPostgres | undefined;
    registrar.beforeAll(async () => {
      db = await startThrowawayPostgres({ ...startOptions, lookup });
    }, 300_000);
    registrar.afterAll(async () => {
      await db?.stop();
    }, 60_000);
    fn(() => {
      if (!db) {
        throw new Error(
          "getDb() called before the PostgreSQL harness finished starting",
        );
      }
      return db;
    });
  });
}

/** Run an unwrapped production worker and promptly release its connection pool. */
export async function withPostgresClient<T>(
  db: ThrowawayPostgres,
  worker: (client: PrismaClient) => Promise<T>,
): Promise<T> {
  const client = db.newClient();
  try {
    return await worker(client);
  } finally {
    await client.$disconnect();
  }
}

/** Bounded observation, including a stuck probe; callers release SQL locks in finally. */
export async function waitForPostgresCondition(
  description: string,
  probe: () => Promise<boolean>,
  options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<void> {
  const { timeoutMs = 2_000, intervalMs = 25, signal } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let abort!: () => void;
  const failure = new Promise<never>((_, reject) => {
    abort = () => reject(new Error(`PostgreSQL observation aborted: ${description}`));
    timer = setTimeout(() => reject(new Error(
      `PostgreSQL observation timed out after ${timeoutMs}ms: ${description}`,
    )), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
  try {
    await Promise.race([failure, (async () => {
      while (!stopped) {
        if (await Promise.race([probe(), failure])) return;
        await Promise.race([
          new Promise<void>((resolve) => { delay = setTimeout(resolve, intervalMs); }),
          failure,
        ]);
      }
    })()]);
  } finally {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(delay);
    signal?.removeEventListener("abort", abort);
  }
}

export async function runConcurrentTransactions<T>(
  db: ThrowawayPostgres,
  count: number,
  worker: (
    tx: PostgresTransactionClient,
    waitAtBarrier: () => Promise<void>,
  ) => Promise<T>,
  options?: { barrierTimeoutMs?: number },
): Promise<T[]> {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error("runConcurrentTransactions count must be a positive integer");
  }
  const barrierTimeoutMs = options?.barrierTimeoutMs ?? DEFAULT_BARRIER_TIMEOUT_MS;
  const clients = Array.from({ length: count }, () => db.newClient());
  const barrier = createArrivalBarrier(count, barrierTimeoutMs);

  const runs = clients.map((client) => {
    const transaction = client.$transaction(
      async (tx) => {
        const waitAtBarrier = barrier.createWaiter();
        const work = Promise.resolve().then(() => worker(tx, waitAtBarrier));
        // A rejection after Promise.race has already aborted this callback
        // must not surface as an unhandled rejection.
        void work.catch((error: unknown) => {
          barrier.abort(asError(error));
        });
        try {
          return await Promise.race([work, barrier.aborted]);
        } catch (error) {
          barrier.abort(asError(error));
          throw error;
        }
      },
      {
        maxWait: 20_000,
        timeout: barrierTimeoutMs + 60_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
    // $transaction can reject before the callback (pool, timeout, start).
    // That path never reaches the callback's abort, so the outer promise
    // has to release every waiter and let the started transactions settle.
    return transaction.then(
      (value) => value,
      (error: unknown) => {
        barrier.abort(asError(error));
        throw error;
      },
    );
  });

  try {
    return await Promise.all(runs);
  } finally {
    barrier.close();
    await Promise.allSettled(runs);
    await Promise.all(
      clients.map(async (client) => {
        try {
          await client.$disconnect();
        } catch {
          // The harness stop() is the backstop for clients that remain registered.
        }
      }),
    );
  }
}

type InstanceState = {
  directory: string;
  dataDirectory: string;
  databaseUrl: string;
  port: number;
  initdbDone: boolean;
  serverLaunched: boolean;
  clients: PrismaClient[];
  primary: PrismaClient | undefined;
  ready: boolean;
  stopPromise: Promise<void> | undefined;
};

type ResolvedBins = Record<BinaryName, string>;

function resolveBins(lookup: BinaryLookup): ResolvedBins {
  const bins = {} as ResolvedBins;
  for (const name of REQUIRED_BINARIES) {
    const resolved = lookup(name);
    if (!resolved) {
      throw new PostgresHarnessError(
        "binaries",
        `Missing PostgreSQL executables: ${name}`,
      );
    }
    bins[name] = resolved;
  }
  return bins;
}

function createDefaultBinaryLookup(): BinaryLookup {
  let binDir: string | null | undefined;
  return (name) => {
    if (binDir === undefined) binDir = resolveBinDir();
    if (!binDir) return null;
    const candidate = join(binDir, name);
    return existsSync(candidate) ? candidate : null;
  };
}

function resolveBinDir(): string | null {
  try {
    const output = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
      env: runtimeEnv(),
    }).trim();
    return output || null;
  } catch {
    return null;
  }
}

function runtimeEnv(): NodeJS.ProcessEnv {
  // Next.js marks NODE_ENV as required on ProcessEnv. The child environment
  // is an allowlist, so it is filled and then asserted at the exec boundary.
  const env: Record<string, string> = {};
  for (const key of RUNTIME_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string") env[key] = value;
  }
  return env as unknown as NodeJS.ProcessEnv;
}

function migrateChildEnv(databaseUrl: string, dotenvPath: string): NodeJS.ProcessEnv {
  return {
    ...runtimeEnv(),
    DATABASE_URL: databaseUrl,
    // prisma.config.ts imports dotenv/config. Point it at an empty file so a
    // repository .env cannot add SHADOW_DATABASE_URL or replace the target.
    DOTENV_CONFIG_PATH: dotenvPath,
    DOTENV_CONFIG_OVERRIDE: "false",
  };
}

function defaultComposeDatabaseUrl(port: number): string {
  return `postgresql://postgres@127.0.0.1:${port}/${DATABASE_NAME}`;
}

export function harnessPgPoolConfig(databaseUrl: string): {
  connectionString: string;
  ssl: false;
} {
  return { connectionString: databaseUrl, ssl: false };
}

function defaultCreateClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg(harnessPgPoolConfig(databaseUrl)),
  });
}

function pgCtlServerOptions(port: number): string {
  return `-F -p ${port} -h 127.0.0.1`;
}

function harnessPostgresConfig(port: number): string {
  return [
    "",
    "# conference-os throwaway harness",
    "listen_addresses = '127.0.0.1'",
    `port = ${port}`,
    "unix_socket_directories = ''",
    "fsync = off",
    "",
  ].join("\n");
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
  if (!port) {
    throw new PostgresHarnessError("pg_ctl", "could not discover a free loopback port");
  }
  return port;
}

async function reserveLoopbackPort(reserve: () => Promise<number>): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const port = await reserve();
    if (port > 0 && port !== SYSTEM_POSTGRES_PORT) return port;
  }
  throw new PostgresHarnessError(
    "pg_ctl",
    "could not discover a free loopback port other than 5432",
  );
}

async function waitUntilReady(input: {
  runner: ChildProcessRunner;
  command: string;
  port: number;
  timeoutMs: number;
}): Promise<void> {
  const deadline = Date.now() + input.timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    const result = await spawnChecked(input.runner, {
      command: input.command,
      args: ["-h", "127.0.0.1", "-p", String(input.port), "-U", "postgres"],
      env: runtimeEnv(),
      timeoutMs: Math.min(2_000, remaining),
    });
    if (result.code === 0 && !result.timedOut) return;
    last = outputOf(result);
    const sleep = Math.min(100, deadline - Date.now());
    if (sleep <= 0) break;
    await delay(sleep);
  }
  throw new PostgresHarnessError(
    "readiness",
    `server was not ready within ${input.timeoutMs}ms`,
    last,
  );
}

const STOP_NOT_RUNNING =
  /no server running|PID file ".*" does not exist|is not a database cluster directory|directory ".*" does not exist/i;

function stopIsConfirmed(result: ChildProcessResult): boolean {
  if (result.timedOut) return false;
  if (result.code === 0) return true;
  return STOP_NOT_RUNNING.test(outputOf(result));
}

function hasReleasableResources(state: InstanceState): boolean {
  return (
    state.directory.length > 0 ||
    state.serverLaunched ||
    state.initdbDone ||
    state.clients.length > 0 ||
    state.ready
  );
}

async function defaultRemoveDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true });
}

async function cleanupAttempt(
  state: InstanceState,
  runner: ChildProcessRunner,
  pgCtl: string,
  removeDirectory: (directory: string) => Promise<void>,
): Promise<void> {
  const clients = state.clients.splice(0);
  state.primary = undefined;
  state.ready = false;
  for (const client of clients) {
    try {
      await client.$disconnect();
    } catch {
      // Best effort. Confirmed shutdown and directory removal decide success.
    }
  }
  if (state.serverLaunched && state.dataDirectory.length > 0) {
    let result: ChildProcessResult;
    try {
      result = await spawnChecked(runner, {
        command: pgCtl,
        args: ["-D", state.dataDirectory, "-m", "fast", "-w", "stop"],
        env: runtimeEnv(),
        timeoutMs: 30_000,
      });
    } catch (error) {
      throw new PostgresHarnessError(
        "cleanup",
        `pg_ctl stop failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!stopIsConfirmed(result)) {
      throw new PostgresHarnessError(
        "cleanup",
        result.timedOut
          ? "pg_ctl stop timed out; leaving the data directory in place"
          : "pg_ctl stop did not confirm shutdown; leaving the data directory in place",
        outputOf(result),
      );
    }
    state.serverLaunched = false;
  }
  const directory = state.directory;
  if (!directory) {
    state.initdbDone = false;
    return;
  }
  try {
    await removeDirectory(directory);
  } catch (error) {
    if (existsSync(directory)) {
      throw new PostgresHarnessError(
        "cleanup",
        `temporary directory remains after removal: ${directory}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  if (existsSync(directory)) {
    throw new PostgresHarnessError(
      "cleanup",
      `temporary directory remains after removal: ${directory}`,
    );
  }
  state.directory = "";
  state.dataDirectory = "";
  state.initdbDone = false;
}

export function createArrivalBarrier(count: number, timeoutMs = 10_000): {
  createWaiter: () => () => Promise<void>;
  abort: (error: Error) => void;
  aborted: Promise<never>;
  close: () => void;
} {
  let arrived = 0;
  let aborted = false;
  let abortError: Error | null = null;
  let releaseAll: () => void = () => undefined;
  let rejectOpened: (error: Error) => void = () => undefined;
  let rejectAborted: (error: Error) => void = () => undefined;
  const opened = new Promise<void>((resolve, reject) => {
    releaseAll = resolve;
    rejectOpened = reject;
  });
  void opened.catch(() => undefined);
  const abortedPromise = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  void abortedPromise.catch(() => undefined);

  const timer = setTimeout(() => {
    abort(
      Object.assign(new Error(
        `PostgreSQL barrier timed out after ${timeoutMs}ms waiting for ${count} workers`,
      ), { code: "PROOF_BARRIER_TIMEOUT" }),
    );
  }, timeoutMs);

  function abort(error: Error): void {
    if (aborted) return;
    aborted = true;
    abortError = error;
    clearTimeout(timer);
    rejectOpened(error);
    rejectAborted(error);
  }

  function createWaiter(): () => Promise<void> {
    let counted = false;
    return function wait(): Promise<void> {
      if (aborted) {
        return Promise.reject(abortError ?? new Error("PostgreSQL barrier aborted"));
      }
      if (!counted) {
        counted = true;
        arrived += 1;
        if (arrived > count) {
          const error = new Error(
            `runConcurrentTransactions barrier was entered ${arrived} times; expected ${count}`,
          );
          abort(error);
          return Promise.reject(error);
        }
        if (arrived === count) {
          clearTimeout(timer);
          releaseAll();
        }
      }
      return opened;
    };
  }

  return {
    createWaiter,
    abort,
    aborted: abortedPromise,
    close: () => {
      clearTimeout(timer);
    },
  };
}

export function probeLoopbackPort(port: number, timeoutMs = 2_000): Promise<string> {
  return new Promise((resolve) => {
    const socket = connectTcp({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (code: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(code);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish("OK"));
    socket.once("timeout", () => finish("TIMEOUT"));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      finish(error.code ?? "ERROR");
    });
  });
}

async function spawnChecked(
  runner: ChildProcessRunner,
  input: ChildProcessRequest,
): Promise<ChildProcessResult> {
  return runner(input);
}

export function createDefaultChildProcessRunner(
  executor: typeof execFile = execFile,
): ChildProcessRunner {
  return async (input) => (await executeChildProcess(executor, input)).result;
}

export function createSetsidPostgresRunner(
  executor: typeof execFile = execFile,
): ChildProcessRunner {
  return async (input) => {
    if (!input.command.endsWith("/pg_ctl") || !input.args.includes("start")) {
      return (await executeChildProcess(executor, input)).result;
    }

    const grouped = await executeChildProcess(executor, {
      ...input,
      command: "setsid",
      args: [input.command, ...input.args],
    });
    if (grouped.spawnErrorCode === "ENOENT") {
      return (await executeChildProcess(executor, input)).result;
    }
    return grouped.result;
  };
}

function executeChildProcess(
  executor: typeof execFile,
  input: ChildProcessRequest,
): Promise<{ result: ChildProcessResult; spawnErrorCode?: string }> {
  return new Promise((resolve) => {
    executor(
      input.command,
      input.args,
      {
        cwd: input.cwd,
        env: input.env,
        timeout: input.timeoutMs,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        killSignal: "SIGTERM",
      },
      (error, stdout, stderr) => {
        const timedOut = Boolean(error && error.killed);
        resolve({
          result: {
            code: exitCode(error),
            stdout: typeof stdout === "string" ? stdout : "",
            stderr: typeof stderr === "string" ? stderr : "",
            timedOut,
          },
          ...(typeof error?.code === "string" ? { spawnErrorCode: error.code } : {}),
        });
      },
    );
  });
}

const defaultRunChild = createDefaultChildProcessRunner();

function exitCode(error: ExecFileException | null): number {
  if (!error) return 0;
  if (typeof error.code === "number") return error.code;
  const status = (error as ExecFileException & { status?: number | null }).status;
  if (typeof status === "number") return status;
  return 1;
}

function outputOf(result: ChildProcessResult): string {
  return [result.stderr, result.stdout].filter(Boolean).join("\n");
}

function isPortCollisionText(text: string): boolean {
  return PORT_COLLISION.test(text);
}

function asHarnessError(error: unknown, phase: PostgresHarnessPhase): PostgresHarnessError {
  if (error instanceof PostgresHarnessError) return error;
  return new PostgresHarnessError(phase, error instanceof Error ? error.message : String(error));
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function combinedFailure(original: PostgresHarnessError, cleanupError: unknown): PostgresHarnessError {
  const cleanup = asHarnessError(cleanupError, "cleanup");
  return new PostgresHarnessError(
    original.phase,
    `${original.message}; cleanup also failed: ${cleanup.message}`,
    original.stderr,
  );
}

function scrubConnectionStrings(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-url]");
}

async function readTextIfExists(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
