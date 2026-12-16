/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "../tests/fixtures/operator-identifiers.mjs";

/**
 * Initializer identity, replay ordering, and ledger checks.
 * Git HEAD and extractDatabaseConnectionTargets are the real ones.
 * SQL / prisma execution is injected. A fake executor is not a live Neon proof.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { readInstallMap } from "./rehearsal-test-fixtures.mjs";
import {
  INIT_PHASES,
  PRISMA_DRIFT_ARGS,
  PRISMA_MIGRATE_RESET_ARGS,
  PRISMA_VERSION,
  initializeRehearsalChild,
  loadTrustedMigrationChecksums,
  migrationSqlChecksum,
  readInstalledPrismaVersion,
  readPrismaMigrationLedger,
  runInitializerCli,
} from "./neon-rehearsal-initialize.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** Literal prisma migrate diff argv. Independent of PRISMA_DRIFT_ARGS. */
const EXPECTED_DRIFT_ARGS = Object.freeze([
  "migrate",
  "diff",
  "--from-config-datasource",
  "--to-schema",
  "prisma/schema.prisma",
  "--exit-code",
  "--script",
]);
const installMap = readInstallMap(import.meta.url);

const canonicalInstallEntry = Object.entries(installMap.installs).find(([, entry]) => entry?.slug === "canonical");
if (!canonicalInstallEntry) throw new Error("canonical install missing");
const CANONICAL_INSTALL_KEY = canonicalInstallEntry[0];
const CANONICAL_PREVIEW_PROJECT_ID = canonicalInstallEntry[1].neon.preview.projectId;
const mappedProduction = Object.values(installMap.installs)
  .map((entry) => entry?.neon?.production)
  .find((production) => production?.projectId && production.projectId !== CANONICAL_PREVIEW_PROJECT_ID);
if (!mappedProduction?.projectId || !mappedProduction.endpointFingerprint) {
  throw new Error("mapped production project missing");
}
const MAPPED_PRODUCTION_PROJECT_ID = mappedProduction.projectId;
const MAPPED_PRODUCTION_FINGERPRINT = mappedProduction.endpointFingerprint;
const ENDPOINT_ID = "ep-rehearsal-child";
const ENDPOINT_HOST = "ep-rehearsal-child.us-east-2.aws.neon.tech";
const PASSWORD = "planted-password-should-not-leak";
const CHILD_URL = `postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?sslmode=require`;
const ALPHA_SQL = "alpha sql\n";
const BETA_SQL = "beta sql\n";
const ALPHA_NAME = "20260101000000_alpha";
const BETA_NAME = "20260202000000_beta";

function git(dir, args) {
  execFileSync("git", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
}

/**
 * @param {string} label
 */
function makeRepo(label) {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "rehearsal-fixture@example.invalid"]);
  git(dir, ["config", "user.name", "Rehearsal Fixture"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "core.symlinks", "true"]);
  writeFileSync(join(dir, "marker"), `${label}\n`);
  git(dir, ["add", "marker"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", label]);
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  return { dir, sha };
}

/**
 * @param {string} sha
 * @param {{ host?: string, projectId?: string, endpointId?: string, workflowSha?: string, runId?: string }} [overrides]
 */
function manifestFor(sha, overrides = {}) {
  const workflowSha = overrides.workflowSha ?? sha;
  const runId = overrides.runId ?? "42123070538";
  return {
    projectId: overrides.projectId ?? CANONICAL_PREVIEW_PROJECT_ID,
    parent: { id: "br-parent-baseline", name: "schema-rehearsal-baseline" },
    child: { id: "br-child-new", name: "cow/pr-73-42123070538" },
    endpoint: {
      id: overrides.endpointId ?? ENDPOINT_ID,
      host: overrides.host ?? ENDPOINT_HOST,
    },
    workflowSha,
    context: {
      eventName: "pull_request_target",
      repository: "The-AIE/conference-os",
      workflowRef: "The-AIE/conference-os/.github/workflows/neon-schema-rehearsal.yml@refs/heads/main",
      workflowSha,
      prNumber: "73",
      runId,
      jobId: "provision",
    },
  };
}

function contextFor(manifest) {
  return { ...manifest.context };
}

/**
 * @param {{ dir: string, sha: string }} repo
 * @param {string} databaseUrl
 * @param {RegExp} pattern
 * @param {{ manifest?: Record<string, unknown>, installMap?: unknown, env?: Record<string, string> }} [overrides]
 */
async function rejectWithZeroSql(repo, databaseUrl, pattern, overrides = {}) {
  const calls = [];
  const manifest = overrides.manifest ?? manifestFor(repo.sha);
  const touch = (name) => () => {
    calls.push(name);
    throw new Error(`${name} called`);
  };
  await assert.rejects(
    () => initializeRehearsalChild({
      cwd: repo.dir,
      databaseUrl,
      manifest,
      context: contextFor(manifest),
      installMap: overrides.installMap ?? installMap,
      env: overrides.env ?? { PATH: process.env.PATH ?? "" },
      trustedMigrations: [{ name: "20260101000000_alpha", checksum: "ab".repeat(32) }],
      runReset: touch("reset"),
      readLedger: touch("ledger"),
      runDrift: touch("drift"),
    }),
    (err) => {
      const message = String(/** @type {Error} */ (err).message);
      assert.match(message, pattern);
      assert.equal(message.includes(PASSWORD), false);
      assert.equal(message.includes("postgresql://"), false);
      assert.equal(message.includes("super-secret-api-key-value"), false);
      return true;
    }
  );
  assert.deepEqual(calls, []);
}

test("installed prisma is 7.10.1 and reset help has no skip-seed switch", () => {
  assert.equal(readInstalledPrismaVersion(repoRoot), PRISMA_VERSION);
  assert.deepEqual([...PRISMA_MIGRATE_RESET_ARGS], ["migrate", "reset", "--force"]);
  const bin = join(repoRoot, "node_modules/prisma/build/index.js");
  const helpEnv = { ...process.env };
  delete helpEnv.DATABASE_URL;
  delete helpEnv.NEON_API_KEY;
  const help = execFileSync(process.execPath, [bin, "migrate", "reset", "--help"], {
    encoding: "utf8",
    cwd: repoRoot,
    env: helpEnv,
  });
  assert.match(help, /--force/);
  assert.doesNotMatch(help, /--skip-seed/);
  assert.doesNotMatch(help, /seed/i);
});

test("real git HEAD S2 rejects a manifest pinned to S1 with zero SQL", async () => {
  const repo = makeRepo("s1");
  try {
    const s1 = repo.sha;
    writeFileSync(join(repo.dir, "marker"), "s2\n");
    git(repo.dir, ["add", "marker"]);
    git(repo.dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "s2"]);
    const s2 = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo.dir, encoding: "utf8" }).trim();
    assert.notEqual(s1, s2);
    assert.equal(s2, execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo.dir, encoding: "utf8" }).trim());
    await rejectWithZeroSql(
      { dir: repo.dir, sha: s2 },
      CHILD_URL,
      /git HEAD does not equal the trusted workflow SHA/,
      { manifest: manifestFor(s2, { workflowSha: s1 }) }
    );
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("canonical URI parsing rejects malicious targets with zero SQL", async () => {
  const repo = makeRepo("identity");
  try {
    const cases = [
      [`postgresql://neondb_owner:${PASSWORD}@localhost/neondb`, /localhost is not a rehearsal child/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@127.0.0.1:5432/neondb`, /localhost is not a rehearsal child/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?hostaddr=203.0.113.10`, /hostaddr is not allowed/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?host=ep-evil.example`, /authority host and driver host disagree/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?host=${ENDPOINT_HOST},ep-other.example`, /multi-host connection string|authority host and driver host disagree/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?options=${encodeURIComponent("endpoint=ep-foreign-selector")}`, /foreign endpoint or project selector/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?options=${encodeURIComponent(`project=${MAPPED_PRODUCTION_PROJECT_ID}`)}`, /foreign endpoint or project selector/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${MAPPED_PRODUCTION_FINGERPRINT}.us-east-2.aws.neon.tech/neondb`, /production fingerprint/, {
        host: `${MAPPED_PRODUCTION_FINGERPRINT}.us-east-2.aws.neon.tech`,
        endpointId: MAPPED_PRODUCTION_FINGERPRINT,
      }],
      [`postgresql://not_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb`, /database role is not neondb_owner/, {}],
      [`postgresql://other_role:${PASSWORD}@${ENDPOINT_HOST}/neondb?user=neondb_owner&sslmode=require`, /database role is not neondb_owner/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?user=other_role&sslmode=require`, /database role is not (?:neondb_owner|\[REDACTED\])/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb?user=neondb_owner&user=other_role&sslmode=require`, /database role is not (?:neondb_owner|\[REDACTED\])/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/postgres`, /database name is not neondb/, {}],
      [`${CHILD_URL}&schema=public&schema=other`, /database schema is not a single rehearsal schema/, {}],
      [`${CHILD_URL}&schema=${encodeURIComponent("bad name")}`, /database schema is not a single rehearsal schema/, {}],
      [`postgresql://neondb_owner:${PASSWORD}@${ENDPOINT_HOST}/neondb`, /database URL does not require certificate validation/, {}],
      [`${CHILD_URL}&sslmode=no-verify`, /database URL does not require certificate validation/, {}],
      [`${CHILD_URL}&sslaccept=accept_invalid_certs`, /database URL does not require certificate validation/, {}],
      [`${CHILD_URL}&uselibpqcompat=true`, /database URL does not require certificate validation/, {}],
      ["not-a-database-url", /database URL is malformed/, {}],
    ];
    for (const [databaseUrl, pattern, manifestOverrides] of cases) {
      await rejectWithZeroSql(
        repo,
        databaseUrl,
        pattern,
        { manifest: manifestFor(repo.sha, manifestOverrides) }
      );
    }
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("a map whose canonical preview was changed to mapped production fails with zero SQL", async () => {
  const repo = makeRepo("map");
  try {
    const altered = structuredClone(installMap);
    altered.installs[CANONICAL_INSTALL_KEY].neon.preview.projectId = MAPPED_PRODUCTION_PROJECT_ID;
    await rejectWithZeroSql(repo, CHILD_URL, /production project/, { installMap: altered });
    await rejectWithZeroSql(
      repo,
      `postgresql://neondb_owner:${PASSWORD}@${MAPPED_PRODUCTION_FINGERPRINT}.us-east-2.aws.neon.tech/neondb`,
      /production project/,
      {
        installMap: altered,
        manifest: manifestFor(repo.sha, {
          projectId: MAPPED_PRODUCTION_PROJECT_ID,
          host: `${MAPPED_PRODUCTION_FINGERPRINT}.us-east-2.aws.neon.tech`,
          endpointId: MAPPED_PRODUCTION_FINGERPRINT,
        }),
      }
    );
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("NEON_API_KEY in the initializer environment fails with zero SQL and is not echoed", async () => {
  const repo = makeRepo("env");
  try {
    await rejectWithZeroSql(repo, CHILD_URL, /NEON_API_KEY is not allowed/, {
      env: { PATH: process.env.PATH ?? "", NEON_API_KEY: "super-secret-api-key-value" },
    });
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

function writeTrustedMigrations() {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-migrations-"));
  const alpha = join(dir, ALPHA_NAME);
  const beta = join(dir, BETA_NAME);
  mkdirSync(alpha);
  mkdirSync(beta);
  writeFileSync(join(alpha, "migration.sql"), ALPHA_SQL);
  writeFileSync(join(beta, "migration.sql"), BETA_SQL);
  return dir;
}

/**
 * Commit the reset inputs the initializer binds to HEAD. The returned SHA
 * is the commit those blobs belong to.
 * @param {string} dir
 */
function commitTrustedResetInputs(dir) {
  const alpha = join(dir, "prisma/migrations", ALPHA_NAME);
  const beta = join(dir, "prisma/migrations", BETA_NAME);
  mkdirSync(alpha, { recursive: true });
  mkdirSync(beta, { recursive: true });
  writeFileSync(join(alpha, "migration.sql"), ALPHA_SQL);
  writeFileSync(join(beta, "migration.sql"), BETA_SQL);
  writeFileSync(join(dir, "prisma/migrations/migration_lock.toml"), "provider = \"postgresql\"\n");
  writeFileSync(join(dir, "prisma/schema.prisma"), "datasource db {\n  provider = \"postgresql\"\n}\n");
  writeFileSync(join(dir, "prisma.config.ts"), "export default { schema: \"prisma/schema.prisma\" };\n");
  git(dir, ["add", "--", "prisma", "prisma.config.ts"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "trusted reset inputs"]);
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

/**
 * @param {string} dir
 */
function headSha(dir) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

function finishedRow(name, checksum, overrides = {}) {
  return {
    migration_name: name,
    checksum,
    finished_at: "2026-01-01T00:00:00.000Z",
    rolled_back_at: null,
    ...overrides,
  };
}

test("reset, bidirectional ledger, and drift run in order and failures do not succeed", async () => {
  const repo = makeRepo("ledger");
  repo.sha = commitTrustedResetInputs(repo.dir);
  const migrationsDir = writeTrustedMigrations();
  try {
    const trusted = loadTrustedMigrationChecksums(migrationsDir);
    assert.deepEqual(
      trusted.map((entry) => entry.checksum),
      ["alpha sql\n", "beta sql\n"].map((sql) => createHash("sha256").update(sql).digest("hex"))
    );
    assert.equal(trusted[0].checksum, migrationSqlChecksum(readFileSync(join(migrationsDir, trusted[0].name, "migration.sql"))));
    const [alpha, beta] = trusted;
    const goodRows = [finishedRow(alpha.name, alpha.checksum), finishedRow(beta.name, beta.checksum)];
    const manifest = manifestFor(repo.sha);
    const base = {
      cwd: repo.dir,
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      migrationsDir,
    };

    const resetCalls = [];
    await assert.rejects(
      () => initializeRehearsalChild({
        ...base,
        runReset(invocation) {
          resetCalls.push("reset");
          assert.deepEqual([...invocation.args], ["migrate", "reset", "--force"]);
          assert.equal(Object.hasOwn(invocation.env, "NEON_API_KEY"), false);
          assert.equal(invocation.args.includes("--skip-seed"), false);
          assert.equal(invocation.args.includes("push"), false);
          return { ok: false };
        },
        readLedger() {
          resetCalls.push("ledger");
          throw new Error("ledger called");
        },
        runDrift() {
          resetCalls.push("drift");
          throw new Error("drift called");
        },
      }),
      /prisma migrate reset failed/
    );
    assert.deepEqual(resetCalls, ["reset"]);

    const cases = [
      {
        pattern: /migration ledger has an extra row/,
        rows: [...goodRows, finishedRow("20260303000000_gamma", "cd".repeat(32))],
      },
      {
        pattern: /migration ledger is missing/,
        rows: [finishedRow(alpha.name, alpha.checksum)],
      },
      {
        pattern: /migration checksum mismatch/,
        rows: [finishedRow(alpha.name, alpha.checksum), finishedRow(beta.name, "ff".repeat(32))],
      },
      {
        pattern: /migration row is not finished/,
        rows: [finishedRow(alpha.name, alpha.checksum), finishedRow(beta.name, beta.checksum, { finished_at: null })],
      },
      {
        pattern: /migration row is rolled back/,
        rows: [finishedRow(alpha.name, alpha.checksum), finishedRow(beta.name, beta.checksum, { rolled_back_at: "2026-02-02T00:00:00.000Z" })],
      },
    ];
    for (const item of cases) {
      const calls = [];
      await assert.rejects(
        () => initializeRehearsalChild({
          ...base,
          runReset(invocation) {
            calls.push("reset");
            assert.deepEqual([...invocation.args], ["migrate", "reset", "--force"]);
            return { ok: true };
          },
          readLedger() {
            calls.push("ledger");
            return item.rows;
          },
          runDrift() {
            calls.push("drift");
            throw new Error("drift called");
          },
        }),
        (err) => {
          assert.match(String(/** @type {Error} */ (err).message), item.pattern);
          assert.equal(String(/** @type {Error} */ (err).message).includes(PASSWORD), false);
          return true;
        }
      );
      assert.deepEqual(calls, ["reset", "ledger"]);
    }

    const driftCalls = [];
    await assert.rejects(
      () => initializeRehearsalChild({
        ...base,
        runReset() {
          driftCalls.push("reset");
          return { ok: true };
        },
        readLedger() {
          driftCalls.push("ledger");
          return goodRows;
        },
        runDrift() {
          driftCalls.push("drift");
          return { ok: true, empty: false };
        },
      }),
      /schema drift is not empty/
    );
    assert.deepEqual(driftCalls, ["reset", "ledger", "drift"]);

    const unsupportedOptionsCalls = [];
    await assert.rejects(() => initializeRehearsalChild({
      ...base,
      databaseUrl: `${CHILD_URL}&options=${encodeURIComponent(`endpoint=ep-rehearsal-child project=${CANONICAL_PREVIEW_PROJECT_ID}`)}`,
      runReset() { unsupportedOptionsCalls.push("reset"); return { ok: true }; },
      readLedger() { unsupportedOptionsCalls.push("ledger"); return goodRows; },
      runDrift() { unsupportedOptionsCalls.push("drift"); return { ok: true, empty: true }; },
    }), /DATABASE_URL target is ambiguous/);
    assert.deepEqual(unsupportedOptionsCalls, []);

    const successCalls = [];
    let seenArgs = null;
    const result = await initializeRehearsalChild({
      ...base,
      databaseUrl: `${CHILD_URL}&options=${encodeURIComponent("endpoint=ep-rehearsal-child")}`,
      runReset(invocation) {
        successCalls.push("reset");
        seenArgs = [...invocation.args];
        throw new Error(`reset exploded ${CHILD_URL}`);
      },
      readLedger() {
        successCalls.push("ledger");
        return goodRows;
      },
      runDrift() {
        successCalls.push("drift");
        return { ok: true, empty: true };
      },
    }).catch((err) => err);
    assert.equal(result instanceof Error, true);
    assert.equal(String(result.message).includes(PASSWORD), false);
    assert.equal(String(result.message).includes("postgresql://"), false);
    assert.deepEqual(successCalls, ["reset"]);
    assert.deepEqual(seenArgs, ["migrate", "reset", "--force"]);

    const okCalls = [];
    const ok = await initializeRehearsalChild({
      ...base,
      runReset(invocation) {
        okCalls.push("reset");
        assert.equal(typeof invocation.env.DATABASE_URL, "string");
        assert.equal(invocation.env.DATABASE_URL.length > 0, true);
        assert.equal(Object.hasOwn(invocation.env, "NEON_API_KEY"), false);
        return { ok: true };
      },
      readLedger() {
        okCalls.push("ledger");
        return goodRows;
      },
      runDrift() {
        okCalls.push("drift");
        return { ok: true, empty: true };
      },
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.steps, ["identity", "reset", "ledger", "drift"]);
    assert.deepEqual(okCalls, ["reset", "ledger", "drift"]);
    assert.equal(ok.projectId, CANONICAL_PREVIEW_PROJECT_ID);
    assert.equal(ok.workflowSha, repo.sha);
    assert.equal(ok.migrationCount, 2);
    assert.equal(JSON.stringify(ok).includes(PASSWORD), false);
    assert.equal(JSON.stringify(ok).includes("postgresql://"), false);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(migrationsDir, { recursive: true, force: true });
  }
});

/**
 * The stub stands in for the pinned Prisma binary. It records the argv the
 * default drift path actually spawned. `runDrift` is intentionally omitted.
 * @param {string} dir
 * @param {string} mode
 */
function writeDriftStub(dir, mode) {
  const stubDir = join(dir, "node_modules/prisma/build");
  mkdirSync(stubDir, { recursive: true });
  writeFileSync(join(dir, "drift-stub-mode.txt"), `${mode}\n`);
  writeFileSync(join(stubDir, "index.js"), `
const fs = require("node:fs");
const mode = fs.readFileSync("drift-stub-mode.txt", "utf8").trim();
const url = String(process.env.DATABASE_URL || "");
fs.writeFileSync("drift-stub-sentinel.json", JSON.stringify({
  args: process.argv.slice(2),
  sawChildHost: url.includes(${JSON.stringify(ENDPOINT_HOST)}),
}));
if (mode === "empty") {
  process.stdout.write("-- This is an empty migration.\\n\\n");
  process.exit(0);
}
if (mode === "blank") process.exit(0);
if (mode === "sql") {
  process.stdout.write('ALTER TABLE "User" ADD COLUMN "x" TEXT;\\n');
  process.exit(0);
}
if (mode === "mixed") {
  process.stdout.write("-- This is an empty migration.\\nALTER TABLE \\"User\\" DROP COLUMN \\"x\\";\\n");
  process.exit(0);
}
if (mode === "exit2") {
  process.stdout.write('ALTER TABLE "User" DROP COLUMN "x";\\n');
  process.stderr.write(url);
  process.exit(2);
}
if (mode === "error") {
  process.stderr.write(url);
  process.exit(1);
}
process.exit(1);
`);
}

test("default drift subprocess accepts Prisma 7.10.1 empty-migration stdout and rejects SQL", async () => {
  const repo = makeRepo("drift-subprocess");
  repo.sha = commitTrustedResetInputs(repo.dir);
  const migrationsDir = writeTrustedMigrations();
  const sentinel = join(repo.dir, "drift-stub-sentinel.json");
  try {
    const trusted = loadTrustedMigrationChecksums(migrationsDir);
    const goodRows = trusted.map((entry) => finishedRow(entry.name, entry.checksum));
    const manifest = manifestFor(repo.sha);
    const base = {
      cwd: repo.dir,
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      migrationsDir,
      trustedMigrations: trusted,
      runReset() {
        return { ok: true };
      },
      readLedger() {
        return goodRows;
      },
    };

    writeDriftStub(repo.dir, "empty");
    const ok = await initializeRehearsalChild(base);
    const seen = JSON.parse(readFileSync(sentinel, "utf8"));
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.steps, ["identity", "reset", "ledger", "drift"]);
    assert.deepEqual([...PRISMA_DRIFT_ARGS], [...EXPECTED_DRIFT_ARGS]);
    assert.deepEqual(seen.args, [...EXPECTED_DRIFT_ARGS]);
    assert.equal(seen.sawChildHost, true);
    assert.equal(JSON.stringify(ok).includes(PASSWORD), false);
    assert.equal(JSON.stringify(seen).includes(PASSWORD), false);
    assert.equal(JSON.stringify(seen).includes("postgresql://"), false);

    for (const mode of ["blank", "sql", "mixed"]) {
      writeDriftStub(repo.dir, mode);
      await assert.rejects(
        () => initializeRehearsalChild(base),
        (err) => {
          const message = String(/** @type {Error} */ (err).message);
          assert.match(message, /schema drift is not empty/);
          assert.equal(message.includes(PASSWORD), false);
          assert.equal(message.includes("postgresql://"), false);
          return true;
        }
      );
      const again = JSON.parse(readFileSync(sentinel, "utf8"));
      assert.deepEqual(again.args, [...EXPECTED_DRIFT_ARGS]);
    }

    for (const mode of ["exit2", "error"]) {
      writeDriftStub(repo.dir, mode);
      await assert.rejects(
        () => initializeRehearsalChild(base),
        (err) => {
          const message = String(/** @type {Error} */ (err).message);
          assert.equal(message.includes(PASSWORD), false);
          assert.equal(message.includes("postgresql://"), false);
          assert.doesNotMatch(message, /schema drift is not empty/);
          return true;
        }
      );
    }

    rmSync(sentinel, { force: true });
    await assert.rejects(
      () => initializeRehearsalChild({
        ...base,
        databaseUrl: `postgresql://neondb_owner:${PASSWORD}@127.0.0.1:5432/neondb`,
      }),
      /localhost is not a rehearsal child/
    );
    assert.equal(existsSync(sentinel), false);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(migrationsDir, { recursive: true, force: true });
  }
});

/**
 * A distinguishable `pg` package. The sentinel records load and query
 * facts only. It does not store the connection string.
 * @param {string} dir
 * @param {{ id: string, rows?: unknown[], ambientDir?: string }} spec
 */
function writePgPackage(dir, spec) {
  const pkgDir = join(dir, "node_modules/pg");
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: spec.id, private: true })}\n`);
  writeFileSync(join(pkgDir, "package.json"), `${JSON.stringify({ name: "pg", main: "index.js" })}\n`);
  const sentinel = join(dir, "pg-sentinel.json");
  writeFileSync(join(pkgDir, "index.js"), `
const fs = require("node:fs");
const sentinel = ${JSON.stringify(sentinel)};
const id = ${JSON.stringify(spec.id)};
const rows = ${JSON.stringify(spec.rows ?? [])};
const ambientDir = ${JSON.stringify(spec.ambientDir ?? "")};
function write(partial) {
  const prev = fs.existsSync(sentinel) ? JSON.parse(fs.readFileSync(sentinel, "utf8")) : {
    id, constructed: 0, connects: 0, queries: [], sawChildHost: false, ambientMatches: false,
  };
  const next = Object.assign({}, prev, partial, { id });
  fs.writeFileSync(sentinel, JSON.stringify(next));
}
class Client {
  constructor(config) {
    const url = String(config && config.connectionString || "");
    write({
      constructed: 1,
      sawChildHost: url.includes(${JSON.stringify(ENDPOINT_HOST)}),
      ambientMatches: ambientDir !== "" && process.cwd() === ambientDir,
      sealedTls: config.ssl?.rejectUnauthorized === true
        && typeof config.ssl.checkServerIdentity === "function"
        && config.ssl.checkServerIdentity("localhost", { subjectaltname: "DNS:" + new URL(url).hostname }) === undefined
        && config.ssl.checkServerIdentity("localhost", { subjectaltname: "DNS:wrong.example" })?.code === "ERR_TLS_CERT_ALTNAME_INVALID"
        && !/(?:^|[?&])sslmode=/.test(url)
        && !/(?:^|[?&])sslmode=(?:require|verify-ca|no-verify|prefer|disable|allow)(?:&|$)/.test(url)
        && !/(?:^|[?&])sslaccept=/.test(url)
        && !/(?:^|[?&])uselibpqcompat=/.test(url),
    });
  }
  async connect() {
    const prev = JSON.parse(fs.readFileSync(sentinel, "utf8"));
    write({ connects: Number(prev.connects || 0) + 1 });
  }
  async query(sql) {
    const prev = JSON.parse(fs.readFileSync(sentinel, "utf8"));
    write({ queries: [...(prev.queries || []), String(sql)] });
    return { rows };
  }
  async end() {}
}
module.exports = { Client };
`);
  return sentinel;
}

test("default ledger loads pg from the trusted checkout while cwd is untrusted", async () => {
  const repo = makeRepo("trusted-pg");
  repo.sha = commitTrustedResetInputs(repo.dir);
  const untrusted = realpathSync(mkdtempSync(join(tmpdir(), "rehearsal-untrusted-pg-")));
  const migrationsDir = writeTrustedMigrations();
  const previous = process.cwd();
  try {
    const trusted = loadTrustedMigrationChecksums(migrationsDir);
    const rows = trusted.map((entry) => finishedRow(entry.name, entry.checksum));
    const trustedSentinel = writePgPackage(repo.dir, {
      id: "trusted-pg",
      rows,
      ambientDir: untrusted,
    });
    const untrustedSentinel = writePgPackage(untrusted, { id: "untrusted-pg" });
    const trustedSource = readFileSync(join(repo.dir, "node_modules/pg/index.js"), "utf8");
    const untrustedSource = readFileSync(join(untrusted, "node_modules/pg/index.js"), "utf8");
    assert.equal(trustedSource.includes(PASSWORD), false);
    assert.equal(untrustedSource.includes(PASSWORD), false);
    assert.equal(trustedSource.includes("postgresql://"), false);
    assert.equal(untrustedSource.includes("postgresql://"), false);

    process.chdir(untrusted);
    await assert.rejects(
      () => readPrismaMigrationLedger(CHILD_URL, ""),
      /trusted checkout cwd is required/
    );
    await assert.rejects(
      () => readPrismaMigrationLedger(CHILD_URL, "   "),
      /trusted checkout cwd is required/
    );
    assert.equal(existsSync(untrustedSentinel), false);
    assert.equal(existsSync(trustedSentinel), false);

    const manifest = manifestFor(repo.sha);
    const result = await initializeRehearsalChild({
      cwd: repo.dir,
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      migrationsDir,
      runReset() {
        return { ok: true };
      },
      runDrift() {
        return { ok: true, empty: true };
      },
    });
    assert.equal(process.cwd(), untrusted);
    assert.equal(result.ok, true);
    assert.deepEqual(result.steps, ["identity", "reset", "ledger", "drift"]);
    assert.equal(result.migrationCount, rows.length);
    assert.equal(existsSync(untrustedSentinel), false);
    const seen = JSON.parse(readFileSync(trustedSentinel, "utf8"));
    assert.equal(seen.id, "trusted-pg");
    assert.equal(seen.constructed, 1);
    assert.equal(seen.connects, 1);
    assert.equal(seen.sawChildHost, true);
    assert.equal(seen.ambientMatches, true);
    assert.equal(seen.queries.length, 1);
    assert.match(seen.queries[0], /FROM "public"\."_prisma_migrations"/);
    const encoded = JSON.stringify(seen);
    assert.equal(encoded.includes(PASSWORD), false);
    assert.equal(encoded.includes("postgresql://"), false);
    assert.equal(JSON.stringify(result).includes(PASSWORD), false);
    assert.equal(JSON.stringify(result).includes("postgresql://"), false);
  } finally {
    process.chdir(previous);
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(untrusted, { recursive: true, force: true });
    rmSync(migrationsDir, { recursive: true, force: true });
  }
});

/**
 * @param {string} dir
 */
function manifestNow(dir) {
  return manifestFor(headSha(dir));
}

/**
 * @param {string} dir
 * @param {RegExp} pattern
 * @param {(() => unknown) | null} [readLedger]
 */
async function rejectInjected(dir, pattern, readLedger = null) {
  const calls = [];
  const manifest = manifestNow(dir);
  await assert.rejects(
    () => initializeRehearsalChild({
      cwd: dir,
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      trustedMigrations: [{ name: "decoy-name", checksum: "ab".repeat(32) }],
      migrationsDir: dir,
      runReset() {
        calls.push("reset");
        return { ok: true };
      },
      readLedger() {
        calls.push("ledger");
        return readLedger ? readLedger() : [];
      },
      runDrift() {
        calls.push("drift");
        return { ok: true, empty: true };
      },
    }),
    (err) => {
      const message = String(/** @type {Error} */ (err).message);
      assert.match(message, pattern);
      assert.equal(message.includes(PASSWORD), false);
      assert.equal(message.includes("postgresql://"), false);
      return true;
    }
  );
  assert.deepEqual(calls, []);
}

/**
 * @param {string} dir
 * @param {RegExp} pattern
 * @param {string} prismaSentinel
 * @param {string} pgSentinel
 */
async function rejectDefault(dir, pattern, prismaSentinel, pgSentinel) {
  const manifest = manifestNow(dir);
  await assert.rejects(
    () => initializeRehearsalChild({
      cwd: dir,
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
    }),
    (err) => {
      const message = String(/** @type {Error} */ (err).message);
      assert.match(message, pattern);
      assert.equal(message.includes(PASSWORD), false);
      assert.equal(message.includes("postgresql://"), false);
      return true;
    }
  );
  assert.equal(existsSync(prismaSentinel), false);
  assert.equal(existsSync(pgSentinel), false);
}

/**
 * @param {string} dir
 */
function restoreResetInputs(dir) {
  rmSync(join(dir, "prisma/migrations", ALPHA_NAME, "migration.sql"), { force: true });
  rmSync(join(dir, ".gitignore"), { force: true });
  rmSync(join(dir, "prisma7.config.ts"), { force: true });
  rmSync(join(dir, "prisma/migrations/19990101000000_ignored"), { recursive: true, force: true });
  rmSync(join(dir, "prisma/migrations/20260303000000_gamma"), { recursive: true, force: true });
  git(dir, ["checkout", "-q", "--", "prisma", "prisma.config.ts"]);
}

/**
 * Default reset and drift binary. Records argv only. No database client.
 * @param {string} dir
 */
function writeDefaultPrismaStub(dir) {
  const stubDir = join(dir, "node_modules/prisma/build");
  mkdirSync(stubDir, { recursive: true });
  writeFileSync(
    join(dir, "node_modules/prisma/package.json"),
    `${JSON.stringify({ name: "prisma", version: PRISMA_VERSION })}\n`
  );
  const sentinel = join(dir, "default-prisma-sentinel.json");
  const source = `
const fs = require("node:fs");
const sentinel = ${JSON.stringify(sentinel)};
const args = process.argv.slice(2);
const url = String(process.env.DATABASE_URL || "");
const prev = fs.existsSync(sentinel) ? JSON.parse(fs.readFileSync(sentinel, "utf8")) : { invocations: [] };
prev.invocations.push({ args, sawChildHost: url.includes(${JSON.stringify(ENDPOINT_HOST)}) });
fs.writeFileSync(sentinel, JSON.stringify(prev));
if (args[0] === "migrate" && args[1] === "diff") {
  process.stdout.write("-- This is an empty migration.\\n\\n");
}
process.exit(0);
`;
  assert.equal(source.includes(PASSWORD), false);
  assert.equal(source.includes("postgresql://"), false);
  writeFileSync(join(stubDir, "index.js"), source);
  return sentinel;
}

test("clean HEAD with no migration history fails before callbacks", async () => {
  const repo = makeRepo("empty-history");
  try {
    await rejectWithZeroSql(repo, CHILD_URL, /trusted migration set is empty/);
    const manifest = manifestFor(repo.sha);
    await assert.rejects(
      () => initializeRehearsalChild({
        cwd: repo.dir,
        databaseUrl: CHILD_URL,
        manifest,
        context: contextFor(manifest),
        installMap,
        env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      }),
      /trusted migration set is empty/
    );
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("HEAD symlink and unclassifiable migration inputs fail before callbacks", async () => {
  const symlinkRepo = makeRepo("head-symlink");
  const oddRepo = makeRepo("unclassifiable");
  try {
    symlinkRepo.sha = commitTrustedResetInputs(symlinkRepo.dir);
    const sql = join(symlinkRepo.dir, "prisma/migrations", ALPHA_NAME, "migration.sql");
    unlinkSync(sql);
    symlinkSync(join(symlinkRepo.dir, "marker"), sql);
    git(symlinkRepo.dir, ["add", "--", `prisma/migrations/${ALPHA_NAME}/migration.sql`]);
    git(symlinkRepo.dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "symlink migration"]);
    await rejectInjected(symlinkRepo.dir, /not a regular blob/);

    oddRepo.sha = commitTrustedResetInputs(oddRepo.dir);
    writeFileSync(join(oddRepo.dir, "prisma/migrations/README.md"), "notes\n");
    git(oddRepo.dir, ["add", "--", "prisma/migrations/README.md"]);
    git(oddRepo.dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "unclassifiable migration input"]);
    await rejectInjected(oddRepo.dir, /unclassifiable reset input prisma\/migrations\/README\.md/);
  } finally {
    rmSync(symlinkRepo.dir, { recursive: true, force: true });
    rmSync(oddRepo.dir, { recursive: true, force: true });
  }
});

test("dirty reset inputs fail before callbacks and a clean commit still replays", async () => {
  const repo = makeRepo("bind-head");
  const decoy = writeTrustedMigrations();
  try {
    repo.sha = commitTrustedResetInputs(repo.dir);
    const sql = join(repo.dir, "prisma/migrations", ALPHA_NAME, "migration.sql");
    const headRows = [
      finishedRow(ALPHA_NAME, migrationSqlChecksum(ALPHA_SQL)),
      finishedRow(BETA_NAME, migrationSqlChecksum(BETA_SQL)),
    ];
    const prismaSentinel = writeDefaultPrismaStub(repo.dir);
    const pgSentinel = writePgPackage(repo.dir, {
      id: "bound-pg",
      rows: headRows,
    });
    const pgSource = readFileSync(join(repo.dir, "node_modules/pg/index.js"), "utf8");
    assert.equal(pgSource.includes(PASSWORD), false);
    assert.equal(pgSource.includes("postgresql://"), false);

    const sha = headSha(repo.dir);
    appendFileSync(sql, "-- altered\n");
    assert.equal(headSha(repo.dir), sha);
    const dirtyStatus = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    assert.match(dirtyStatus, /prisma\/migrations\/20260101000000_alpha\/migration\.sql/);
    await rejectInjected(repo.dir, /differs from trusted HEAD prisma\/migrations\/20260101000000_alpha\/migration\.sql/, () => [
      finishedRow(ALPHA_NAME, migrationSqlChecksum(readFileSync(sql))),
      finishedRow(BETA_NAME, migrationSqlChecksum(BETA_SQL)),
    ]);
    await rejectDefault(
      repo.dir,
      /differs from trusted HEAD prisma\/migrations\/20260101000000_alpha\/migration\.sql/,
      prismaSentinel,
      pgSentinel
    );
    restoreResetInputs(repo.dir);

    const gamma = join(repo.dir, "prisma/migrations/20260303000000_gamma");
    mkdirSync(gamma);
    writeFileSync(join(gamma, "migration.sql"), "gamma sql\n");
    await rejectInjected(repo.dir, /not in trusted HEAD prisma\/migrations\/20260303000000_gamma/);
    restoreResetInputs(repo.dir);

    writeFileSync(join(repo.dir, ".gitignore"), "prisma/migrations/19990101000000_ignored/\n");
    const hidden = join(repo.dir, "prisma/migrations/19990101000000_ignored");
    mkdirSync(hidden);
    writeFileSync(join(hidden, "migration.sql"), "ignored sql\n");
    const visible = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    const ignored = execFileSync("git", ["status", "--porcelain", "--ignored", "-uall"], {
      cwd: repo.dir,
      encoding: "utf8",
    });
    assert.equal(visible.includes("19990101000000_ignored"), false);
    assert.equal(ignored.includes("19990101000000_ignored"), true);
    await rejectInjected(repo.dir, /not in trusted HEAD prisma\/migrations\/19990101000000_ignored/);
    restoreResetInputs(repo.dir);

    unlinkSync(sql);
    await rejectInjected(repo.dir, /missing from the worktree prisma\/migrations\/20260101000000_alpha\/migration\.sql/);
    restoreResetInputs(repo.dir);

    unlinkSync(sql);
    symlinkSync(join(repo.dir, "marker"), sql);
    await rejectInjected(repo.dir, /reset input is a symlink prisma\/migrations\/20260101000000_alpha\/migration\.sql/);
    restoreResetInputs(repo.dir);

    unlinkSync(sql);
    execFileSync("mkfifo", [sql]);
    await rejectInjected(repo.dir, /not a regular file prisma\/migrations\/20260101000000_alpha\/migration\.sql/);
    restoreResetInputs(repo.dir);

    appendFileSync(join(repo.dir, "prisma/schema.prisma"), "// dirty\n");
    await rejectInjected(repo.dir, /differs from trusted HEAD prisma\/schema\.prisma/);
    restoreResetInputs(repo.dir);

    appendFileSync(join(repo.dir, "prisma.config.ts"), "// dirty\n");
    await rejectInjected(repo.dir, /differs from trusted HEAD prisma\.config\.ts/);
    restoreResetInputs(repo.dir);

    appendFileSync(join(repo.dir, "prisma/migrations/migration_lock.toml"), "# dirty\n");
    await rejectInjected(repo.dir, /differs from trusted HEAD prisma\/migrations\/migration_lock\.toml/);
    restoreResetInputs(repo.dir);

    writeFileSync(join(repo.dir, "prisma7.config.ts"), "export default {};\n");
    await rejectInjected(repo.dir, /not in trusted HEAD prisma7\.config\.ts/);
    restoreResetInputs(repo.dir);

    const blobBefore = execFileSync("git", ["rev-parse", `HEAD:prisma/migrations/${ALPHA_NAME}/migration.sql`], {
      cwd: repo.dir,
      encoding: "utf8",
    }).trim();
    writeFileSync(
      join(repo.dir, ".gitattributes"),
      `prisma/migrations/${ALPHA_NAME}/migration.sql filter=rehearsal-forbidden\n`
    );
    git(repo.dir, ["add", "--", ".gitattributes"]);
    git(repo.dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "filtered migration input"]);
    const blobAfter = execFileSync("git", ["rev-parse", `HEAD:prisma/migrations/${ALPHA_NAME}/migration.sql`], {
      cwd: repo.dir,
      encoding: "utf8",
    }).trim();
    assert.equal(blobAfter, blobBefore);
    await rejectInjected(repo.dir, /working-tree attribute prisma\/migrations\/20260101000000_alpha\/migration\.sql: filter/);
    await rejectDefault(
      repo.dir,
      /working-tree attribute prisma\/migrations\/20260101000000_alpha\/migration\.sql: filter/,
      prismaSentinel,
      pgSentinel
    );
    git(repo.dir, ["rm", "-q", "--", ".gitattributes"]);
    git(repo.dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "remove filter"]);
    assert.equal(existsSync(prismaSentinel), false);
    assert.equal(existsSync(pgSentinel), false);

    writeFileSync(join(decoy, ALPHA_NAME, "migration.sql"), "decoy sql\n");
    const decoyTrusted = loadTrustedMigrationChecksums(decoy);
    assert.notEqual(decoyTrusted[0].checksum, headRows[0].checksum);
    const manifest = manifestNow(repo.dir);
    const calls = [];
    const ok = await initializeRehearsalChild({
      cwd: repo.dir,
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      trustedMigrations: decoyTrusted,
      migrationsDir: decoy,
      runReset() {
        calls.push("reset");
        return { ok: true };
      },
      readLedger() {
        calls.push("ledger");
        return headRows;
      },
      runDrift() {
        calls.push("drift");
        return { ok: true, empty: true };
      },
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.steps, ["identity", "reset", "ledger", "drift"]);
    assert.deepEqual(calls, ["reset", "ledger", "drift"]);
    assert.equal(ok.migrationCount, 2);
    assert.equal(ok.workflowSha, headSha(repo.dir));
    assert.deepEqual(
      ok.checksumSet.map((row) => row.checksum),
      headRows.map((row) => row.checksum),
    );
    assert.equal(ok.driftEmpty, true);
    assert.equal(JSON.stringify(ok).includes(PASSWORD), false);
    assert.equal(JSON.stringify(ok).includes("postgresql://"), false);

    const mismatchCalls = [];
    await assert.rejects(
      () => initializeRehearsalChild({
        cwd: repo.dir,
        databaseUrl: CHILD_URL,
        manifest: manifestNow(repo.dir),
        context: contextFor(manifestNow(repo.dir)),
        installMap,
        env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
        trustedMigrations: decoyTrusted,
        migrationsDir: decoy,
        runReset() {
          mismatchCalls.push("reset");
          return { ok: true };
        },
        readLedger() {
          mismatchCalls.push("ledger");
          return decoyTrusted.map((entry) => finishedRow(entry.name, entry.checksum));
        },
        runDrift() {
          mismatchCalls.push("drift");
          return { ok: true, empty: true };
        },
      }),
      /migration checksum mismatch/
    );
    assert.deepEqual(mismatchCalls, ["reset", "ledger"]);

    const rolledCalls = [];
    await assert.rejects(
      () => initializeRehearsalChild({
        cwd: repo.dir,
        databaseUrl: CHILD_URL,
        manifest: manifestNow(repo.dir),
        context: contextFor(manifestNow(repo.dir)),
        installMap,
        env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
        runReset() {
          rolledCalls.push("reset");
          return { ok: true };
        },
        readLedger() {
          rolledCalls.push("ledger");
          return [
            finishedRow(ALPHA_NAME, headRows[0].checksum, { rolled_back_at: "2026-02-02T00:00:00.000Z" }),
            headRows[1],
          ];
        },
        runDrift() {
          rolledCalls.push("drift");
          return { ok: true, empty: true };
        },
      }),
      /migration row is rolled back/
    );
    assert.deepEqual(rolledCalls, ["reset", "ledger"]);

    const openCalls = [];
    await assert.rejects(
      () => initializeRehearsalChild({
        cwd: repo.dir,
        databaseUrl: CHILD_URL,
        manifest: manifestNow(repo.dir),
        context: contextFor(manifestNow(repo.dir)),
        installMap,
        env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
        runReset() {
          openCalls.push("reset");
          return { ok: true };
        },
        readLedger() {
          openCalls.push("ledger");
          return [finishedRow(ALPHA_NAME, headRows[0].checksum, { finished_at: null }), headRows[1]];
        },
        runDrift() {
          openCalls.push("drift");
          return { ok: true, empty: true };
        },
      }),
      /migration row is not finished/
    );
    assert.deepEqual(openCalls, ["reset", "ledger"]);

    const driftCalls = [];
    await assert.rejects(
      () => initializeRehearsalChild({
        cwd: repo.dir,
        databaseUrl: CHILD_URL,
        manifest: manifestNow(repo.dir),
        context: contextFor(manifestNow(repo.dir)),
        installMap,
        env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
        runReset() {
          driftCalls.push("reset");
          return { ok: true };
        },
        readLedger() {
          driftCalls.push("ledger");
          return headRows;
        },
        runDrift() {
          driftCalls.push("drift");
          return { ok: true, empty: false };
        },
      }),
      /schema drift is not empty/
    );
    assert.deepEqual(driftCalls, ["reset", "ledger", "drift"]);

    const bound = await initializeRehearsalChild({
      cwd: repo.dir,
      databaseUrl: CHILD_URL,
      manifest: manifestNow(repo.dir),
      context: contextFor(manifestNow(repo.dir)),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
    });
    assert.equal(bound.ok, true);
    assert.deepEqual(bound.steps, ["identity", "reset", "ledger", "drift"]);
    assert.equal(bound.migrationCount, 2);
    assert.equal(bound.workflowSha, headSha(repo.dir));
    const spawned = JSON.parse(readFileSync(prismaSentinel, "utf8"));
    assert.deepEqual(spawned.invocations.map((item) => item.args), [
      ["migrate", "reset", "--force"],
      [...EXPECTED_DRIFT_ARGS],
    ]);
    assert.equal(spawned.invocations.every((item) => item.sawChildHost === true), true);
    const pg = JSON.parse(readFileSync(pgSentinel, "utf8"));
    assert.equal(pg.id, "bound-pg");
    assert.equal(pg.constructed, 1);
    assert.equal(pg.connects, 1);
    assert.equal(pg.queries.length, 1);
    assert.match(pg.queries[0], /FROM "public"\."_prisma_migrations"/);
    const encoded = `${JSON.stringify(spawned)}\n${JSON.stringify(pg)}\n${JSON.stringify(bound)}`;
    assert.equal(encoded.includes(PASSWORD), false);
    assert.equal(encoded.includes("postgresql://"), false);
    assert.deepEqual(
      bound.checksumSet.map((row) => row.checksum),
      headRows.map((row) => row.checksum),
    );
    assert.equal(bound.driftEmpty, true);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(decoy, { recursive: true, force: true });
  }
});

const PLANTED_KEY = "super-secret-api-key-value";
const CLI_SHA = "a".repeat(40);

/**
 * @param {Record<string, string | undefined>} [extra]
 */
function initializerCliEnv(extra = {}) {
  return {
    CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS,
    PATH: process.env.PATH ?? "",
    EVENT_NAME: "pull_request_target",
    REPOSITORY: "The-AIE/conference-os",
    WORKFLOW_REF: "The-AIE/conference-os/.github/workflows/neon-schema-rehearsal.yml@refs/heads/main",
    WORKFLOW_SHA: CLI_SHA,
    PR_NUMBER: "73",
    RUN_ID: "42123070538",
    JOB_ID: "provision",
    DATABASE_URL: CHILD_URL,
    ...extra,
  };
}

/**
 * @param {string} dir
 * @param {string} workflowSha
 */
function writeCliManifest(dir, workflowSha) {
  const manifest = manifestFor(workflowSha);
  const path = join(dir, "manifest.json");
  writeFileSync(path, `${JSON.stringify(manifest)}\n`);
  return path;
}

function successResult(workflowSha) {
  return {
    ok: true,
    steps: [...INIT_PHASES],
    workflowSha,
    projectId: CANONICAL_PREVIEW_PROJECT_ID,
    childId: "br-child-new",
    migrationCount: 1,
    checksumSet: [{ name: ALPHA_NAME, checksum: "ab".repeat(32) }],
    driftEmpty: true,
  };
}

test("initializer CLI awaits the real default and refuses a key in the actual process env", async () => {
  assert.doesNotMatch(runInitializerCli.toString(), /runReset|readLedger|runDrift|prismaBin|trustedMigrations/);
  assert.match(runInitializerCli.toString(), /initializeRehearsalChild/);
  const source = readFileSync(fileURLToPath(new URL("./neon-rehearsal-initialize.mjs", import.meta.url)), "utf8");
  assert.match(source, /runInitializerCli\(process\.env\)/);

  const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-cli-"));
  const receiptPath = join(dir, "init-receipt.json");
  const env = initializerCliEnv({
    REHEARSAL_MANIFEST_PATH: writeCliManifest(dir, CLI_SHA),
    INIT_RECEIPT_PATH: receiptPath,
  });
  let called = false;
  await assert.rejects(
    () => runInitializerCli({ ...env, NEON_API_KEY: PLANTED_KEY }, {
      initialize() {
        called = true;
        return successResult(CLI_SHA);
      },
    }),
    /NEON_API_KEY is not allowed/,
  );
  assert.equal(called, false);
  assert.equal(existsSync(receiptPath), false);

  for (const [key, pattern] of [
    ["SKIP_NEON", /rejects an API key or override/],
    ["NEON_API", /rejects an API key or override/],
    ["REHEARSAL_SKIP_INIT", /rejects an API key or override/],
    ["REHEARSAL_INIT_CWD", /rejects an API key or override/],
    ["PRISMA_SCHEMA_ENGINE_BG_CONSENT", /AI consent override/],
    ["CHECKPOINT_DISABLE", /AI consent override/],
  ]) {
    called = false;
    await assert.rejects(
      () => runInitializerCli({ ...env, [key]: "1" }, {
        initialize() {
          called = true;
          return successResult(CLI_SHA);
        },
      }),
      pattern,
    );
    assert.equal(called, false, key);
  }

  /** @type {Record<string, unknown> | null} */
  let seen = null;
  const receipt = await runInitializerCli(env, {
    cwd: repoRoot,
    initialize(options) {
      seen = options;
      return successResult(CLI_SHA);
    },
  });
  assert.ok(seen);
  assert.equal(seen.env, env);
  assert.equal(seen.cwd, repoRoot);
  assert.deepEqual(
    Object.keys(seen).sort(),
    ["context", "cwd", "databaseUrl", "env", "installMap", "manifest"],
  );
  assert.equal(receipt.publicationPresent, false);
  assert.equal(receipt.capture, false);
  assert.equal(receipt.driftEmpty, true);
  assert.deepEqual(receipt.steps, [...INIT_PHASES]);
  assert.equal(receipt.workflowSha, CLI_SHA);
  assert.equal(receipt.migrationCount, 1);
  assert.equal(receipt.checksumSet[0].checksum, "ab".repeat(32));
  const written = readFileSync(receiptPath, "utf8");
  assert.equal(written.includes(PASSWORD), false);
  assert.equal(written.includes("postgresql://"), false);
  assert.equal(written.includes(PLANTED_KEY), false);

  await assert.rejects(
    () => runInitializerCli(env, {
      initialize() {
        return { ...successResult(CLI_SHA), steps: ["reset", "identity", "ledger", "drift"] };
      },
    }),
    /phases are not the trusted order/,
  );
  rmSync(dir, { recursive: true, force: true });
});

test("initializer CLI default binding fails a mismatched HEAD with zero publication", () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-cli-real-"));
  const receiptPath = join(dir, "nested", "init-receipt.json");
  const script = fileURLToPath(new URL("./neon-rehearsal-initialize.mjs", import.meta.url));
  const env = initializerCliEnv({
    REHEARSAL_MANIFEST_PATH: writeCliManifest(dir, CLI_SHA),
    INIT_RECEIPT_PATH: receiptPath,
  });
  try {
    let status = 0;
    let stderr = "";
    try {
      execFileSync(process.execPath, [script], {
        cwd: repoRoot,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.fail("default binding should reject a mismatched HEAD");
    } catch (err) {
      const error = /** @type {{ status?: number, stderr?: string }} */ (err);
      status = error.status ?? 0;
      stderr = String(error.stderr ?? "");
    }
    assert.equal(status, 1);
    assert.match(stderr, /git HEAD does not equal the trusted workflow SHA/);
    assert.equal(stderr.includes(PASSWORD), false);
    assert.equal(stderr.includes("postgresql://"), false);
    assert.equal(stderr.includes(PLANTED_KEY), false);
    assert.equal(existsSync(receiptPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("initializer entrypoint refuses a key, a skip flag, and consent before any receipt", () => {
  const script = fileURLToPath(new URL("./neon-rehearsal-initialize.mjs", import.meta.url));
  const cases = [
    {
      extra: { NEON_API_KEY: PLANTED_KEY },
      pattern: /NEON_API_KEY is not allowed in the initializer environment/,
    },
    {
      extra: { SKIP_NEON: "1" },
      pattern: /initializer process rejects an API key or override/,
    },
    {
      extra: { NEON_API: "https://evil.example/api/v2" },
      pattern: /initializer process rejects an API key or override/,
    },
    {
      extra: { PRISMA_SCHEMA_ENGINE_BG_CONSENT: "1" },
      pattern: /initializer process rejects an AI consent override/,
    },
  ];
  for (const { extra, pattern } of cases) {
    const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-entry-"));
    const receiptPath = join(dir, "init-receipt.json");
    const env = initializerCliEnv({
      REHEARSAL_MANIFEST_PATH: writeCliManifest(dir, CLI_SHA),
      INIT_RECEIPT_PATH: receiptPath,
      ...extra,
    });
    let stderr = "";
    try {
      let status = 0;
      try {
        execFileSync(process.execPath, [script], {
          cwd: repoRoot,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        assert.fail(`entrypoint should have failed for ${Object.keys(extra).join(",")}`);
      } catch (err) {
        const error = /** @type {{ status?: number, stderr?: string }} */ (err);
        status = error.status ?? 0;
        stderr = String(error.stderr ?? "");
      }
      assert.equal(status, 1, Object.keys(extra).join(","));
      assert.match(stderr, pattern, Object.keys(extra).join(","));
      assert.match(stderr, /::error::/);
      assert.equal(stderr.includes(PLANTED_KEY), false);
      assert.equal(stderr.includes("https://evil.example"), false);
      assert.equal(existsSync(receiptPath), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("initializer CLI rejects one joined phase string before writing a receipt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-phases-"));
  const receiptPath = join(dir, "init-receipt.json");
  const env = initializerCliEnv({
    REHEARSAL_MANIFEST_PATH: writeCliManifest(dir, CLI_SHA),
    INIT_RECEIPT_PATH: receiptPath,
  });
  try {
    await assert.rejects(
      () => runInitializerCli(env, {
        cwd: repoRoot,
        initialize() {
          return { ...successResult(CLI_SHA), steps: ["identity,reset,ledger,drift"] };
        },
      }),
      /phases are not the trusted order/,
    );
    assert.equal(existsSync(receiptPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("initializer CLI reads INIT_RECEIPT_PATH before the child is reset", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rehearsal-init-receipt-"));
  const env = initializerCliEnv({
    REHEARSAL_MANIFEST_PATH: writeCliManifest(dir, CLI_SHA),
  });
  delete env.INIT_RECEIPT_PATH;
  let called = false;
  try {
    await assert.rejects(
      () => runInitializerCli(env, {
        cwd: repoRoot,
        initialize() {
          called = true;
          return successResult(CLI_SHA);
        },
      }),
      /INIT_RECEIPT_PATH is missing/,
    );
    assert.equal(called, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ledger SQL names the schema Prisma reset and TLS is sealed for both clients", async () => {
  const repo = makeRepo("schema-tls");
  repo.sha = commitTrustedResetInputs(repo.dir);
  const migrationsDir = writeTrustedMigrations();
  try {
    const trusted = loadTrustedMigrationChecksums(migrationsDir);
    const rows = trusted.map((entry) => finishedRow(entry.name, entry.checksum));
    const pgSentinel = writePgPackage(repo.dir, { id: "schema-pg", rows });
    const manifest = manifestFor(repo.sha);
    /** @type {string} */
    let prismaUrl = "";
    const rehearsalUrl = `${CHILD_URL}&schema=rehearsal&user=neondb_owner`;
    const result = await initializeRehearsalChild({
      cwd: repo.dir,
      databaseUrl: rehearsalUrl,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      migrationsDir,
      runReset(invocation) {
        prismaUrl = invocation.env.DATABASE_URL;
        return { ok: true };
      },
      runDrift() {
        return { ok: true, empty: true };
      },
    });
    assert.equal(result.ok, true);
    assert.match(prismaUrl, /(?:^|[?&])sslmode=require(?:&|$)/);
    assert.match(prismaUrl, /(?:^|[?&])sslaccept=strict(?:&|$)/);
    assert.doesNotMatch(prismaUrl, /(?:^|[?&])sslmode=verify-full(?:&|$)/);
    assert.match(prismaUrl, /(?:^|[?&])schema=rehearsal(?:&|$)/);
    assert.equal(prismaUrl.includes(PASSWORD), true);
    const seen = JSON.parse(readFileSync(pgSentinel, "utf8"));
    assert.equal(seen.sealedTls, true);
    assert.equal(seen.queries.length, 1);
    assert.match(seen.queries[0], /FROM "rehearsal"\."_prisma_migrations"/);
    assert.equal(JSON.stringify(seen).includes(PASSWORD), false);

    rmSync(pgSentinel, { force: true });
    const publicSentinel = writePgPackage(repo.dir, { id: "public-pg", rows });
    let publicUrl = "";
    await initializeRehearsalChild({
      cwd: repo.dir,
      databaseUrl: `postgresql://neondb%5Fowner:${PASSWORD}@${ENDPOINT_HOST}/neondb?sslmode=require`,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
      migrationsDir,
      runReset(invocation) {
        publicUrl = invocation.env.DATABASE_URL;
        return { ok: true };
      },
      runDrift() {
        return { ok: true, empty: true };
      },
    });
    assert.match(publicUrl, /(?:^|[?&])sslmode=require(?:&|$)/);
    assert.match(publicUrl, /(?:^|[?&])sslaccept=strict(?:&|$)/);
    assert.doesNotMatch(publicUrl, /sslmode=verify-full/);
    const publicSeen = JSON.parse(readFileSync(publicSentinel, "utf8"));
    assert.match(publicSeen.queries[0], /FROM "public"\."_prisma_migrations"/);
  } finally {
    rmSync(repo.dir, { recursive: true, force: true });
    rmSync(migrationsDir, { recursive: true, force: true });
  }
});

test("relative checkout cwd is resolved once for prisma and the ledger loader", async () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "rehearsal-rel-parent-")));
  const dir = join(parent, "trusted");
  mkdirSync(dir);
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "rehearsal-fixture@example.invalid"]);
  git(dir, ["config", "user.name", "Rehearsal Fixture"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  writeFileSync(join(dir, "marker"), "relative\n");
  git(dir, ["add", "marker"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "relative"]);
  const sha = commitTrustedResetInputs(dir);
  const headRows = [
    finishedRow(ALPHA_NAME, migrationSqlChecksum(ALPHA_SQL)),
    finishedRow(BETA_NAME, migrationSqlChecksum(BETA_SQL)),
  ];
  const prismaSentinel = writeDefaultPrismaStub(dir);
  const pgSentinel = writePgPackage(dir, { id: "relative-pg", rows: headRows });
  const previous = process.cwd();
  try {
    process.chdir(parent);
    const manifest = manifestFor(sha);
    const result = await initializeRehearsalChild({
      cwd: "trusted",
      databaseUrl: CHILD_URL,
      manifest,
      context: contextFor(manifest),
      installMap,
      env: { PATH: process.env.PATH ?? "", CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS },
    });
    assert.equal(result.ok, true);
    assert.equal(existsSync(prismaSentinel), true);
    assert.equal(existsSync(pgSentinel), true);
    const spawned = JSON.parse(readFileSync(prismaSentinel, "utf8"));
    assert.deepEqual(spawned.invocations.map((item) => item.args), [
      ["migrate", "reset", "--force"],
      [...EXPECTED_DRIFT_ARGS],
    ]);
    const pg = JSON.parse(readFileSync(pgSentinel, "utf8"));
    assert.equal(pg.sealedTls, true);
    assert.match(pg.queries[0], /FROM "public"\."_prisma_migrations"/);
  } finally {
    process.chdir(previous);
    rmSync(parent, { recursive: true, force: true });
  }
});
