#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Run: node --test scripts/migration-ledger-renames.test.mjs
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { requirePinnedCommits } from "./lib/pinned-history.mjs";
import {
  RENAMES,
  applyLedgerRenames,
  connectAndApplyLedgerRenames,
  sslForDatabaseUrl,
} from "./migration-ledger-renames.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Pinned with `git show <sha>:path`. Do not resolve this via merge-base. */
const PINNED_BASE_SHA = "76ae7ceb4e800a87f51b80605f06c4e1f99eb413";

const SHA256 = {
  "20261114213200_volunteer_interest_program":
    "eeefde01f8f083a8500571aa3a6453740a72d8c95d005577092ad870658c2ff6",
  "20261114213300_volunteer_same_event_constraints":
    "02f985d2dd237742fe0a5d090b2a0ef8bfd63463f1b535bdac83809bc47f3107",
};

const INTEREST = {
  from: "20261114213200_volunteer_interest_program",
  to: "20261105193300_volunteer_interest_program",
};
const CONSTRAINTS = {
  from: "20261114213300_volunteer_same_event_constraints",
  to: "20261105200345_volunteer_same_event_constraints",
};
const OTHER = "20260717023105_baseline";

function line(from, to) {
  return `[schema] Renamed _prisma_migrations migration_name from ${from} to ${to}.`;
}

function row(id, migrationName, checksum) {
  return { id, migration_name: migrationName, checksum };
}

/**
 * In-memory `_prisma_migrations`. Updates apply to the open transaction and
 * become visible only on COMMIT. ROLLBACK restores the last commit.
 *
 * @param {{ tableExists?: boolean, rows: { id: string, migration_name: string, checksum: string }[] }} input
 */
function createLedgerClient(input) {
  const tableExists = input.tableExists !== false;
  const committed = input.rows.map((entry) => ({ ...entry }));
  let working = committed.map((entry) => ({ ...entry }));
  let open = false;
  /** @type {{ sql: string, params: unknown[] }[]} */
  const queries = [];

  return {
    queries,
    transactionOpen() {
      return open;
    },
    visibleRows() {
      const source = open ? working : committed;
      return source.map((entry) => ({ ...entry }));
    },
    async query(sql, params = []) {
      const text = String(sql).replace(/\s+/g, " ").trim();
      const bound = Array.isArray(params) ? [...params] : [];
      queries.push({ sql: text, params: bound });
      if (text === "BEGIN") {
        if (open) throw new Error("transaction already open");
        open = true;
        working = committed.map((entry) => ({ ...entry }));
        return { rows: [], rowCount: 0 };
      }
      if (text === "COMMIT") {
        if (!open) throw new Error("no transaction");
        committed.splice(0, committed.length, ...working.map((entry) => ({ ...entry })));
        open = false;
        return { rows: [], rowCount: 0 };
      }
      if (text === "ROLLBACK") {
        open = false;
        working = committed.map((entry) => ({ ...entry }));
        return { rows: [], rowCount: 0 };
      }
      if (text.startsWith("SELECT to_regclass")) {
        return {
          rows: [{ rel: tableExists ? "public._prisma_migrations" : null }],
          rowCount: 1,
        };
      }
      if (!tableExists) {
        throw new Error('relation "_prisma_migrations" does not exist');
      }
      if (!open) throw new Error(`query outside a transaction: ${text}`);
      if (text.startsWith("SELECT") && text.includes("FOR UPDATE")) {
        const [fromName, toName] = bound;
        const found = working.filter(
          (entry) => entry.migration_name === fromName || entry.migration_name === toName
        );
        return {
          rows: found.map((entry) => ({ migration_name: entry.migration_name })),
          rowCount: found.length,
        };
      }
      if (text.startsWith("UPDATE")) {
        const [toName, fromName] = bound;
        const matches = working.filter((entry) => entry.migration_name === fromName);
        for (const entry of matches) {
          entry.migration_name = String(toName);
          if (/checksum/i.test(text)) entry.checksum = "mutated-checksum";
        }
        return {
          rows: matches.map((entry) => ({ migration_name: entry.migration_name })),
          rowCount: matches.length,
        };
      }
      throw new Error(`unexpected SQL: ${text}`);
    },
  };
}

function updates(client) {
  return client.queries.filter((query) => query.sql.startsWith("UPDATE"));
}

describe("migration ledger renames", { concurrency: 1 }, () => {
  it("exports exactly the two volunteer directory pairs", () => {
    assert.deepEqual([...RENAMES], [INTEREST, CONSTRAINTS]);
  });

  it("e2561ac1 already records the current volunteer names, so plain deploy does not replay them (#612)", async (t) => {
    const upgradeBase = "e2561ac169c1e03dd7847b3ef01175f3fc5f1843";
    if (!requirePinnedCommits(t, [upgradeBase], { cwd: repoRoot })) return;
    // Only inspect history reachable from main; no install-branch objects or DB access.
    execFileSync("git", ["merge-base", "--is-ancestor", upgradeBase, "origin/main"], { cwd: repoRoot });
    const baseNames = execFileSync("git", ["ls-tree", "--name-only", `${upgradeBase}:prisma/migrations`], {
      cwd: repoRoot, encoding: "utf8",
    }).trim().split("\n");
    const rows = [];
    for (const pair of [INTEREST, CONSTRAINTS]) {
      assert.ok(baseNames.includes(pair.to), `${pair.to} must already be applied at the upgrade base`);
      assert.equal(baseNames.includes(pair.from), false);
      const path = `prisma/migrations/${pair.to}/migration.sql`;
      const baseBytes = execFileSync("git", ["show", `${upgradeBase}:${path}`], { cwd: repoRoot });
      const currentBytes = readFileSync(join(repoRoot, path));
      assert.deepEqual(currentBytes, baseBytes);
      const checksum = createHash("sha256").update(baseBytes).digest("hex");
      assert.equal(checksum, SHA256[pair.from]);
      rows.push(row(pair.to, pair.to, checksum));
    }
    // Prisma identifies pending migrations by directory name. Both current
    // names are already in this source-derived ledger before any preflight.
    assert.deepEqual(RENAMES.filter(({ to }) => !rows.some((entry) => entry.migration_name === to)), []);
    const client = createLedgerClient({ rows });
    assert.deepEqual(await applyLedgerRenames(client, { log() {} }), []);
    assert.deepEqual(client.visibleRows(), rows);
    assert.equal(client.queries.some(({ sql }) => sql.startsWith("UPDATE")), false);
  });

  it("hashes the pinned-base migration.sql bytes as identical to this branch", (t) => {
    assert.equal(PINNED_BASE_SHA, "76ae7ceb4e800a87f51b80605f06c4e1f99eb413");
    if (!requirePinnedCommits(t, [PINNED_BASE_SHA], { cwd: repoRoot })) return;
    for (const pair of [INTEREST, CONSTRAINTS]) {
      const basePath = `prisma/migrations/${pair.from}/migration.sql`;
      const headPath = `prisma/migrations/${pair.to}/migration.sql`;
      const args = ["show", `${PINNED_BASE_SHA}:${basePath}`];
      assert.equal(args[0], "show");
      assert.equal(args.some((arg) => arg.includes("merge-base")), false);
      const pinned = execFileSync("git", args, { cwd: repoRoot });
      const head = readFileSync(join(repoRoot, headPath));
      const pinnedHash = createHash("sha256").update(pinned).digest("hex");
      const headHash = createHash("sha256").update(head).digest("hex");
      assert.equal(pinnedHash, headHash);
      assert.equal(pinnedHash, SHA256[pair.from]);
      assert.ok(pinned.length > 0);
    }
  });

  it("renames a ledger that has only the old names and does not edit checksums", async () => {
    const client = createLedgerClient({
      rows: [
        row("interest", INTEREST.from, "interest-checksum"),
        row("constraints", CONSTRAINTS.from, "constraints-checksum"),
        row("other", OTHER, "baseline-checksum"),
      ],
    });
    const lines = [];
    const renamed = await applyLedgerRenames(client, { log: (entry) => lines.push(entry) });
    assert.deepEqual(renamed, [INTEREST, CONSTRAINTS]);
    assert.deepEqual(lines, [line(INTEREST.from, INTEREST.to), line(CONSTRAINTS.from, CONSTRAINTS.to)]);
    assert.equal(client.transactionOpen(), false);
    assert.deepEqual(client.visibleRows(), [
      row("interest", INTEREST.to, "interest-checksum"),
      row("constraints", CONSTRAINTS.to, "constraints-checksum"),
      row("other", OTHER, "baseline-checksum"),
    ]);
    const written = updates(client);
    assert.equal(written.length, 2);
    assert.deepEqual(written[0].params, [INTEREST.to, INTEREST.from]);
    assert.deepEqual(written[1].params, [CONSTRAINTS.to, CONSTRAINTS.from]);
    for (const query of written) {
      assert.match(query.sql, /SET migration_name = \$1/);
      assert.doesNotMatch(query.sql, /checksum/i);
    }
  });

  it("does nothing when only the new names are recorded", async () => {
    const original = [
      row("interest", INTEREST.to, "interest-checksum"),
      row("constraints", CONSTRAINTS.to, "constraints-checksum"),
      row("other", OTHER, "baseline-checksum"),
    ];
    const client = createLedgerClient({ rows: original });
    const lines = [];
    const renamed = await applyLedgerRenames(client, { log: (entry) => lines.push(entry) });
    assert.deepEqual(renamed, []);
    assert.deepEqual(lines, []);
    assert.equal(updates(client).length, 0);
    assert.equal(client.transactionOpen(), false);
    assert.deepEqual(client.visibleRows(), original);
  });

  it("does nothing when neither name is recorded", async () => {
    const original = [row("other", OTHER, "baseline-checksum")];
    const client = createLedgerClient({ rows: original });
    const lines = [];
    const renamed = await applyLedgerRenames(client, { log: (entry) => lines.push(entry) });
    assert.deepEqual(renamed, []);
    assert.deepEqual(lines, []);
    assert.equal(updates(client).length, 0);
    assert.deepEqual(client.visibleRows(), original);
  });

  it("throws when both names exist and leaves every row unchanged", async () => {
    const original = [
      row("old", INTEREST.from, "interest-checksum"),
      row("new", INTEREST.to, "interest-checksum"),
      row("other", OTHER, "baseline-checksum"),
    ];
    const client = createLedgerClient({ rows: original });
    const lines = [];
    await assert.rejects(
      () => applyLedgerRenames(client, { log: (entry) => lines.push(entry) }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /both names are already recorded/);
        assert.match(error.message, new RegExp(INTEREST.from));
        assert.match(error.message, new RegExp(INTEREST.to));
        return true;
      }
    );
    assert.deepEqual(lines, []);
    assert.equal(updates(client).length, 0);
    assert.equal(client.transactionOpen(), false);
    assert.deepEqual(client.visibleRows(), original);
  });

  it("rolls back an earlier rename in the same transaction when a later pair has both names", async () => {
    const original = [
      row("interest", INTEREST.from, "interest-checksum"),
      row("constraints-old", CONSTRAINTS.from, "constraints-checksum"),
      row("constraints-new", CONSTRAINTS.to, "constraints-checksum"),
      row("other", OTHER, "baseline-checksum"),
    ];
    const client = createLedgerClient({ rows: original });
    const lines = [];
    await assert.rejects(
      () => applyLedgerRenames(client, { log: (entry) => lines.push(entry) }),
      /both names are already recorded/
    );
    assert.deepEqual(lines, []);
    assert.equal(client.transactionOpen(), false);
    assert.deepEqual(client.visibleRows(), original);
  });

  it("does nothing when _prisma_migrations does not exist", async () => {
    const client = createLedgerClient({
      tableExists: false,
      rows: [row("interest", INTEREST.from, "interest-checksum")],
    });
    const lines = [];
    const renamed = await applyLedgerRenames(client, { log: (entry) => lines.push(entry) });
    assert.deepEqual(renamed, []);
    assert.deepEqual(lines, []);
    assert.equal(client.transactionOpen(), false);
    assert.equal(
      client.queries.some((query) => query.sql.startsWith("UPDATE") || query.sql.includes("FOR UPDATE")),
      false
    );
  });

  it("fails closed when two rows share the old name", async () => {
    const original = [
      row("a", INTEREST.from, "one"),
      row("b", INTEREST.from, "two"),
    ];
    const client = createLedgerClient({ rows: original });
    await assert.rejects(
      () => applyLedgerRenames(client, { log: () => undefined }),
      /Expected exactly one/
    );
    assert.equal(client.transactionOpen(), false);
    assert.deepEqual(client.visibleRows(), original);
  });

  it("logs one console line per renamed row when no logger is injected", async () => {
    const client = createLedgerClient({
      rows: [row("interest", INTEREST.from, "interest-checksum")],
    });
    const lines = [];
    const original = console.log;
    console.log = (entry) => {
      lines.push(entry);
    };
    try {
      await applyLedgerRenames(client);
    } finally {
      console.log = original;
    }
    assert.deepEqual(lines, [line(INTEREST.from, INTEREST.to)]);
  });

  it("build.mjs runs the preflight immediately before migrate deploy", () => {
    const source = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
    const marker = "await connectAndApplyLedgerRenames(databaseUrl);";
    assert.equal(source.split(marker).length - 1, 1);
    const callAt = source.indexOf(marker);
    const deployAt = source.indexOf('["migrate", "deploy"]', callAt);
    assert.ok(deployAt > callAt);
    const skipAt = source.lastIndexOf("if (!migrateDecision.run)", callAt);
    const elseAt = source.indexOf("} else {", skipAt);
    assert.ok(skipAt > 0 && skipAt < callAt);
    assert.ok(elseAt > skipAt && elseAt < callAt);
    assert.match(source.slice(callAt, deployAt), /retryTransientDatabaseOperation/);
  });

  it("apply-production-migrations runs the preflight after the host guard and before diff", () => {
    const source = readFileSync(new URL("./apply-production-migrations.mjs", import.meta.url), "utf8");
    const marker = "const renameLedger = input.renameLedger ?? connectAndApplyLedgerRenames;";
    const call = "await renameLedger(databaseUrl);";
    const markerAt = source.indexOf(marker);
    const callAt = source.indexOf(call, markerAt);
    assert.ok(markerAt > 0 && callAt > markerAt);
    const diffAt = source.indexOf("const diffResult = await readDiff();", callAt);
    const deployAt = source.indexOf('["migrate", "deploy"]', callAt);
    const hostAt = source.lastIndexOf("assertProductionDatabaseUrl", callAt);
    assert.ok(hostAt > 0 && hostAt < callAt);
    assert.ok(diffAt > callAt);
    assert.ok(deployAt > diffAt);
  });

  it("opens a loopback client without TLS, applies, and closes it", async () => {
    const url = "postgresql://postgres@127.0.0.1:9/conference_os_test";
    /** @type {{ connectionString: string, ssl: false | { rejectUnauthorized: boolean } } | undefined} */
    let seen;
    let ended = false;
    class FakeClient {
      constructor(config) {
        seen = config;
      }
      async connect() {}
      async query(sql) {
        const text = String(sql).replace(/\s+/g, " ").trim();
        if (text === "BEGIN" || text === "ROLLBACK") return { rows: [], rowCount: 0 };
        if (text.startsWith("SELECT to_regclass")) return { rows: [{ rel: null }], rowCount: 1 };
        throw new Error(text);
      }
      async end() {
        ended = true;
      }
    }
    const renamed = await connectAndApplyLedgerRenames(url, { Client: FakeClient });
    assert.deepEqual(renamed, []);
    assert.equal(ended, true);
    assert.equal(seen.connectionString, url);
    assert.equal(seen.ssl, false);
    assert.equal(sslForDatabaseUrl(url), false);
  });

  it("redacts a database password when the preflight cannot connect", async () => {
    const url = "postgresql://user:s3cret-token@ep-example.neon.tech/neondb?sslmode=require";
    class FakeClient {
      constructor(config) {
        assert.deepEqual(config.ssl, { rejectUnauthorized: true });
      }
      async connect() {
        throw new Error("connect failed for password=s3cret-token");
      }
      async end() {}
    }
    await assert.rejects(
      () => connectAndApplyLedgerRenames(url, { Client: FakeClient }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Migration ledger rename preflight failed/);
        assert.equal(error.message.includes("s3cret-token"), false);
        return true;
      }
    );
  });

  for (const [code, safeCode] of [
    ["CERT_REVOKED", "DATABASE_TLS"],
    ["ERR_TLS_UNKNOWN", "DATABASE_TLS"],
    ["ERR_SSL_TLSV1_ALERT_UNKNOWN_CA", "DATABASE_TLS"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "ERR_TLS_CERT_ALTNAME_INVALID"],
  ]) {
    it(`preserves the single sanitized connect failure for ${code}`, async () => {
      const url = new URL("postgresql://database.example/app");
      url.username = encodeURIComponent("reader@:/%25");
      url.password = encodeURIComponent("fixture@:/%40");
      let ended = false;
      class RefusingClient {
        async connect() {
          throw Object.assign(new Error(`${url} private certificate identity`), {
            code, cert: { raw: "private certificate bytes" },
            host: url.hostname, detail: "private query value",
          });
        }
        async query() { assert.fail("connect failure must prevent ledger work"); }
        async end() { ended = true; }
      }
      await assert.rejects(
        connectAndApplyLedgerRenames(url.toString(), { Client: RefusingClient }),
        error => {
          const message = `Database maintenance connection failed (tls; ${safeCode}).`;
          assert.equal(error.message, `Migration ledger rename preflight failed: ${message}`);
          assert.equal(error.cause.category, "tls");
          assert.equal(error.cause.code, safeCode);
          assert.equal(error.cause.message, message);
          assert.equal(error.cause.cause.category, "tls");
          assert.equal(error.cause.cause.code, safeCode);
          assert.equal(error.cause.cause.message, "Database connection tls.");
          assert.equal(error.cause.cause.cause, undefined);
          for (const diagnostic of [error, error.cause, error.cause.cause]) {
            for (const key of ["cert", "host", "detail"]) assert.equal(Object.hasOwn(diagnostic, key), false);
          }
          return true;
        }
      );
      assert.equal(ended, true);
    });
  }

  for (const failure of ["ledger refusal", "SQL failure", "undefined SQL failure"]) {
    it(`redacts the outer ${failure} without a connection cause`, async () => {
      const url = new URL("postgresql://database.example/app");
      const username = "reader@:/%25", password = "fixture@:/%40";
      url.username = encodeURIComponent(username); url.password = encodeURIComponent(password);
      const original = [row("old", INTEREST.from, "one"), row("new", INTEREST.to, "one")];
      const ledger = createLedgerClient({ rows: original });
      let ended = false;
      class FailingClient {
        async connect() {}
        async query(sql, params) {
          if (failure === "undefined SQL failure" && sql.includes("FOR UPDATE")) return Promise.reject();
          if (failure === "SQL failure" && sql.includes("FOR UPDATE")) {
            throw Object.assign(new Error(`SQL failed for ${url}; ${username}; ${password}; ${url.username}; ${url.password}`), {
              code: "23505", detail: "private query value",
            });
          }
          return ledger.query(sql, params);
        }
        async end() { ended = true; }
      }
      await assert.rejects(
        connectAndApplyLedgerRenames(url.toString(), { Client: FailingClient }),
        error => {
          assert.equal(Object.hasOwn(error, "cause"), false);
          if (failure === "SQL failure") {
            assert.equal(error.message, "Migration ledger rename preflight failed: SQL failed for [REDACTED_DATABASE_URL]; [REDACTED]; [REDACTED]; [REDACTED]; [REDACTED]");
          } else if (failure === "undefined SQL failure") {
            assert.equal(error.message, "Migration ledger rename preflight failed: undefined");
          } else {
            assert.match(error.message, /^Migration ledger rename preflight failed: Refusing to rename/);
            assert.match(error.message, /both names are already recorded/);
          }
          assert.equal(Object.hasOwn(error, "detail"), false);
          return true;
        }
      );
      assert.equal(ended, true);
      assert.equal(ledger.transactionOpen(), false);
      assert.deepEqual(ledger.visibleRows(), original);
      assert.equal(ledger.queries.at(-1).sql, "ROLLBACK");
    });
  }
});
