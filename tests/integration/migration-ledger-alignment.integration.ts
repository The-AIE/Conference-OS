/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Issue #380 fresh-database and schema-diff proofs on the #275 harness.
 *
 * Prisma 7.10.1 does not accept the Prisma 6 flags named in the issue
 * (`--to-schema-datamodel`, `--shadow-database-url`). `prisma migrate diff
 * --help` lists `--to-schema` and reads the shadow database from
 * `SHADOW_DATABASE_URL` via prisma.config.ts. `scripts/build.mjs` documents
 * the same rename. This test runs:
 *
 *   prisma migrate diff \
 *     --from-migrations prisma/migrations \
 *     --to-schema prisma/schema.prisma \
 *     --exit-code
 *
 * with SHADOW_DATABASE_URL set to a second empty database on the harness
 * server. The shadow database is not the database `migrate deploy` just
 * filled: Prisma resets the shadow database, which would destroy the column
 * proof. A missing shadow URL makes Prisma exit 1 ("You must set
 * datasource.shadowDatabaseUrl"); that is a failure, not an empty diff.
 */
import { execFile, execFileSync, type ExecFileException } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PRISMA_BIN = join(REPO_ROOT, "node_modules", ".bin", "prisma");
const SHADOW_DATABASE = "conference_os_shadow";
const DIFF_TIMEOUT_MS = 180_000;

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

type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

function postgresBindir(): string {
  let output: string;
  try {
    output = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      timeout: 10_000,
    }).trim();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`pg_config --bindir failed: ${detail}`);
  }
  if (!output) {
    throw new Error("pg_config --bindir returned an empty path");
  }
  return output;
}

function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd: REPO_ROOT, env, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr, timedOut: false });
          return;
        }
        const coded = error as ExecFileException;
        if (typeof coded.code === "number") {
          resolve({ code: coded.code, stdout, stderr, timedOut: false });
          return;
        }
        if (coded.signal === "SIGTERM" || coded.killed) {
          resolve({ code: 1, stdout, stderr, timedOut: true });
          return;
        }
        reject(error);
      },
    );
  });
}

function childEnv(databaseUrl: string, shadowUrl: string, dotenvPath: string): NodeJS.ProcessEnv {
  // Next.js marks NODE_ENV as required on ProcessEnv. The child environment
  // is an allowlist, so it is filled and then asserted at the exec boundary.
  const env: Record<string, string> = {};
  for (const key of RUNTIME_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string") env[key] = value;
  }
  env.DATABASE_URL = databaseUrl;
  env.SHADOW_DATABASE_URL = shadowUrl;
  // prisma.config.ts imports dotenv/config. An empty file stops a repository
  // .env from replacing either URL with a live database.
  env.DOTENV_CONFIG_PATH = dotenvPath;
  env.DOTENV_CONFIG_OVERRIDE = "false";
  return env as unknown as NodeJS.ProcessEnv;
}

async function shadowDatabaseUrl(databaseUrl: string): Promise<string> {
  const url = new URL(databaseUrl);
  const port = url.port;
  if (!port) {
    throw new Error("harness database URL has no port");
  }
  const bindir = postgresBindir();
  const common = [
    "-h",
    "127.0.0.1",
    "-p",
    port,
    "-U",
    "postgres",
    "--no-password",
  ];
  const env = childEnv(databaseUrl, databaseUrl, "/dev/null");
  // The harness cluster is new each run. Drop first so a second call in the
  // same server (this file calls this twice) does not fail createdb with
  // "already exists" and turn a green diff into a false gate failure.
  const dropped = await runCommand(
    join(bindir, "dropdb"),
    ["--if-exists", ...common, SHADOW_DATABASE],
    env,
    30_000,
  );
  if (dropped.timedOut || dropped.code !== 0) {
    throw new Error(
      `dropping ${SHADOW_DATABASE} failed (code ${dropped.code}): ${dropped.stdout}\n${dropped.stderr}`,
    );
  }
  const created = await runCommand(
    join(bindir, "createdb"),
    [...common, SHADOW_DATABASE],
    env,
    30_000,
  );
  if (created.timedOut || created.code !== 0) {
    throw new Error(
      `creating ${SHADOW_DATABASE} failed (code ${created.code}): ${created.stdout}\n${created.stderr}`,
    );
  }
  url.pathname = `/${SHADOW_DATABASE}`;
  return url.toString();
}

describeWithPostgres("migration ledger alignment (#380)", (getDb) => {
  let result: CommandResult;

  // Replaying the entire ledger is fixture work. Await process completion before
  // any test can reset the shadow database or the harness can tear down Postgres.
  // The hook budget covers pg_config (10s), drop/create (30s each), and the
  // existing diff deadline (180s), with room to close pipes and remove the file.
  beforeAll(async () => {
    const db = getDb();
    const shadowUrl = await shadowDatabaseUrl(db.databaseUrl);
    const dotenvDir = await mkdtemp(join(tmpdir(), "cos-ledger-diff-"));
    const dotenvPath = join(dotenvDir, "empty.env");
    try {
      await writeFile(dotenvPath, "", "utf8");
      result = await runCommand(
        PRISMA_BIN,
        [
          "migrate",
          "diff",
          "--from-migrations",
          "prisma/migrations",
          "--to-schema",
          "prisma/schema.prisma",
          "--exit-code",
        ],
        childEnv(db.databaseUrl, shadowUrl, dotenvPath),
        DIFF_TIMEOUT_MS,
      );
    } finally {
      await rm(dotenvDir, { recursive: true, force: true });
    }
  }, 300_000);

  it("prisma migrate diff from migrations to the schema exits 0", () => {
    const output = `${result.stdout}\n${result.stderr}`;
    expect(result.timedOut, output).toBe(false);
    expect(result.code, output).toBe(0);
    expect(output).toMatch(/No difference detected/);
  });

  it("recreates the shadow database when that name already exists", async () => {
    const db = getDb();
    const first = await shadowDatabaseUrl(db.databaseUrl);
    const second = await shadowDatabaseUrl(db.databaseUrl);
    expect(second).toBe(first);
    expect(new URL(second).pathname).toBe(`/${SHADOW_DATABASE}`);
  });

  it("ScholarshipApplication.homeState is nullable text after migrate deploy", async () => {
    const db = getDb();
    const rows = await db.client.$queryRaw<
      Array<{ column_name: string; is_nullable: string; data_type: string }>
    >`
      SELECT column_name, is_nullable, data_type
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'ScholarshipApplication'
        AND column_name = 'homeState'
    `;
    expect(rows).toEqual([
      { column_name: "homeState", is_nullable: "YES", data_type: "text" },
    ]);
  });
});
