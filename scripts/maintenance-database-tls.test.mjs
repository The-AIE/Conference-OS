/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "../tests/fixtures/operator-identifiers.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket, createSecureContext, rootCertificates } from "node:tls";
import { after, test } from "node:test";
import pg from "pg";
import { parse as parsePgUrl } from "pg-connection-string";
import { inspect } from "node:util";
import { verifyDsarIndexes } from "./dsar-index-validity.mjs";
import { pgConfigForDatabaseUrl, prismaDatabaseUrl, safeDatabaseConnectionError } from "./lib/maintenance-database-policy.mjs";
import { connectAndApplyLedgerRenames } from "./migration-ledger-renames.mjs";
import { createPgClient, createPrismaRunner, CATALOG_COLUMNS_SQL, PRISMA_MIGRATIONS_EXISTS_SQL, main as rollbackMain } from "./neon-rehearsal-rollback.mjs";

test("follow-up URL startup switches fail before ledger client construction", async () => {
  const prior = process.env.PGOPTIONS;
  process.env.PGOPTIONS = "-c search_path=inert_schema";
  const base = "postgresql://reader@database.example/app";
  let clients = 0;
  class ForbiddenClient { constructor() { clients += 1; throw new Error("unexpected client"); } }
  try {
    for (const value of ["-c search_path=other", "--search_path=other", "endpoint=ep-inert -c search_path=other", "endpoint=ep-inert --search_path=other", "search_path=other", "project=inert", "endpoint=ep-inert endpoint=ep-other", "endpoint=", "inert"]) {
      const url = `${base}?options=${encodeURIComponent(value)}`;
      assert.throws(() => pgConfigForDatabaseUrl(url), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
      assert.throws(() => prismaDatabaseUrl(url), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
      await assert.rejects(connectAndApplyLedgerRenames(url, { Client: ForbiddenClient }), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
    }
    assert.equal(clients, 0);
    for (const query of ["", "?options=", "?options=%20"]) {
      const config = pgConfigForDatabaseUrl(base + query);
      assert.equal(new URL(config.connectionString).searchParams.has("options"), false);
      assert.equal(config.options, " ");
      const client = new pg.Client(config);
      assert.equal(client.connectionParameters.options, " ");
      assert.equal(client.connectionParameters.host, "database.example");
      assert.equal(client.connectionParameters.database, "app");
      assert.equal(client.connectionParameters.user, "reader");
      assert.deepEqual(client.ssl, { rejectUnauthorized: true });
    }
    const selectorUrl = `${base}?options=endpoint%3Dep-inert`;
    const selected = pgConfigForDatabaseUrl(selectorUrl);
    assert.equal(new URL(selected.connectionString).searchParams.has("options"), false);
    assert.equal(new pg.Client(selected).connectionParameters.options, "endpoint=ep-inert");
    assert.equal(new URL(prismaDatabaseUrl(selectorUrl)).searchParams.get("options"), "endpoint=ep-inert");
    for (const query of ["?options=inert&options=", "?options=&options=-c%20search_path%3Dother", "?options=endpoint%3Dep-inert&options=endpoint%3Dep-inert"]) assert.throws(() => pgConfigForDatabaseUrl(base + query));
    assert.throws(() => pgConfigForDatabaseUrl(base, { options: "-c search_path=other" }));
  } finally {
    if (prior === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = prior;
  }
});

test("follow-up restoring URL options precedence is independently mutation-proven", async () => {
  const source = readFileSync(new URL("./lib/maintenance-database-policy.mjs", import.meta.url), "utf8");
  const start = source.indexOf("  // Validate startup options before removing the URL override.");
  const end = source.indexOf("  // Serialize decoded credentials", start);
  assert.ok(start > 0 && end > start);
  const mutant = source.slice(0, start) + '  const startupOptions = parsed.searchParams.getAll("options").at(-1) || " ";\n' + source.slice(end);
  const changed = await import(`data:text/javascript;base64,${Buffer.from(mutant).toString("base64")}`);
  const prior = process.env.PGOPTIONS;
  process.env.PGOPTIONS = "-c search_path=inert_schema";
  try {
    const local = "postgresql://conference_os@127.0.0.1:55432/conference_os_local";
    const unsafe = `${local}?options=-c%20search_path%3Dother`;
    assert.throws(() => pgConfigForDatabaseUrl(unsafe));
    assert.equal(new pg.Client(changed.pgConfigForDatabaseUrl(unsafe)).connectionParameters.options, "-c search_path=other");
    assert.equal(new pg.Client(changed.pgConfigForDatabaseUrl(local)).connectionParameters.options, " ");
    assert.equal(new pg.Client(pgConfigForDatabaseUrl(local)).connectionParameters.options, " ");
  } finally {
    if (prior === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = prior;
  }
});

test("database query overrides refuse before maintenance clients or subprocesses", async (t) => {
  const { applyProductionMigrations } = await import("./apply-production-migrations.mjs");
  const { readPrismaMigrationLedger } = await import("./neon-rehearsal-initialize.mjs");
  const { createDefaultStampClient, productionPrismaDatabaseUrl } = await import("./build-disposable-stamp-guard.mjs");
  const dir = maintenanceTestDirectory(t, "database-override-");
  mkdirSync(path.join(dir, "node_modules/pg"), { recursive: true });
  const sentinel = path.join(dir, "unexpected-client");
  writeFileSync(path.join(dir, "node_modules/pg/index.js"), `module.exports.Client = class { constructor() { require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "constructed"); throw Error("unexpected client"); } };`);
  const queries = ["database=other", "database=app", "database=", "database",
    "database=app&database=other", "database=other&database=", "database=&database=app",
    "database=app&database=app", "%64atabase=other", "data%62ase=app", "database=%61pp",
    "database=other%2Fname", "database=other+name", "database=%00", "database=app&%64atabase=other"];
  const cases = queries.map((query, index) => [index, `/app?sslmode=verify-full&${query}`]);
  cases.push(...["/app/other", "/app/"].map(pathname => [pathname, `${pathname}?sslmode=verify-full`]));
  for (const [index, target] of cases) {
    const url = `postgresql://reader@database.example${target}`;
    if (typeof index === "number") assert.ok(new URL(url).searchParams.has("database"));
    assert.doesNotThrow(() => parsePgUrl(url)); // Accepted syntax, regardless of driver precedence.
    let work = 0;
    const forbidden = () => { work++; throw new Error("unexpected maintenance work"); };
    class Spy { constructor() { forbidden(); } connect = forbidden; query = forbidden; end = forbidden; $disconnect = forbidden; }
    const env = { DATABASE_URL: url };
    const actions = {
      policy: () => pgConfigForDatabaseUrl(url), prisma: () => prismaDatabaseUrl(url),
      ledger: () => connectAndApplyLedgerRenames(url, { Client: Spy }),
      dsar: () => verifyDsarIndexes(url, fixtureDir, { Client: Spy }),
      "rollback-client": () => createPgClient(url, { ClientImpl: Spy }),
      capture: () => rollbackMain(["capture"], { env, ClientImpl: Spy, runPrisma: forbidden }),
      rollback: () => rollbackMain(["rollback"], { env, ClientImpl: Spy, runPrisma: forbidden }),
      "injected-rollback": () => rollbackMain(["rollback"], { env, connect: forbidden, runPrisma: forbidden }),
      subprocess: () => createPrismaRunner({ env, spawnImpl: forbidden })(["db", "execute", "--file", "rollback.sql"]),
      apply: () => applyProductionMigrations({ databaseUrl: url, allowNonProductionHost: true, renameLedger: forbidden, verifyIndexes: forbidden, runCommand: forbidden }),
      initializer: () => readPrismaMigrationLedger(url, dir),
      stamp: () => createDefaultStampClient(url, { loadPrismaClient: forbidden }),
      "stamp-url": () => productionPrismaDatabaseUrl(url),
    };
    for (const [consumer, action] of Object.entries(actions)) await t.test(`${consumer} form ${index}`, async (subtest) => {
      work = 0; rmSync(sentinel, { force: true });
      subtest.after(() => { assert.equal(work, 0); assert.equal(existsSync(sentinel), false); });
      await assert.rejects(async () => action(), error => {
        assert.equal(error.code, consumer === "stamp" && typeof index === "number" ? "STAMP_PARAMETER_UNSUPPORTED" : "DATABASE_URL_TARGET_AMBIGUOUS");
        if (typeof index === "string") assert.equal(error.message, consumer === "stamp"
          ? "[disposable-stamp] DATABASE_URL_TARGET_AMBIGUOUS: Refusing build. Database target or environment overrides are ambiguous."
          : "DATABASE_URL target is ambiguous. Use an explicit database path and consistent URL target fields without environment fallbacks. Refusing to connect.");
        assert.doesNotMatch(inspect(error), /database\.example|reader|other/);
        return true;
      });
    });
  }
});
// Exercise the constructors used by each maintenance path, not just the helper.
async function driverConfig(maintenancePath, url) {
  let config;
  class RecordingClient {
    constructor(options) { config = options; }
    async connect() {}
    async query() { return { rows: maintenancePath === "dsar"
      ? [{ name: "dsar_test", valid: true, definition: 'CREATE INDEX "dsar_test" ON "probe" ("id");' }]
      : [{ rel: null }] }; }
    async end() {}
  }
  if (maintenancePath === "ledger") {
    await connectAndApplyLedgerRenames(url, { Client: RecordingClient });
  } else if (maintenancePath === "dsar") {
    await verifyDsarIndexes(url, fixtureDir, { Client: RecordingClient });
  } else {
    createPgClient(url, { ClientImpl: RecordingClient });
  }
  return config;
}
const certificateDirectories = new Set();
function certificateFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "cos-maintenance-tls-"));
  certificateDirectories.add(dir);
  const ca = path.join(dir, "ca.pem"), caKey = path.join(dir, "ca.key");
  const key = path.join(dir, "server.key"), csr = path.join(dir, "server.csr");
  const cert = path.join(dir, "server.pem"), extensions = path.join(dir, "extensions.cnf");
  const openssl = (args) => execFileSync("openssl", args, { stdio: "ignore" });
  openssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey,
    "-out", ca, "-days", "1", "-subj", "/CN=Maintenance test CA", "-addext", "basicConstraints=critical,CA:TRUE"]);
  openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", csr, "-subj", "/CN=localhost"]);
  writeFileSync(extensions, "subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n");
  openssl(["x509", "-req", "-in", csr, "-CA", ca, "-CAkey", caKey, "-CAcreateserial",
    "-out", cert, "-days", "1", "-extfile", extensions]);
  return { dir, ca, context: createSecureContext({ key: readFileSync(key), cert: readFileSync(cert) }) };
}
// Policy tables need a readable CA, never a subprocess or generated key.
const fixtureDir = mkdtempSync(path.join(tmpdir(), "cos-maintenance-policy-"));
mkdirSync(path.join(fixtureDir, "001_dsar_test"));
writeFileSync(path.join(fixtureDir, "001_dsar_test/migration.sql"), 'CREATE INDEX "dsar_test" ON "probe" ("id");');
const policyCa = path.join(fixtureDir, "ca.pem"); writeFileSync(policyCa, rootCertificates[0]);
const opensslAvailable = spawnSync("openssl", ["version"], { stdio: "ignore" }).status === 0;
let certificates;
function sharedCertificates() { return certificates ??= certificateFixture(); }
after(() => {
  assert.ok(certificateDirectories.size <= 1);
  for (const dir of [fixtureDir, ...certificateDirectories]) {
    rmSync(dir, { recursive: true, force: true }); assert.equal(existsSync(dir), false);
  }
});
for (const maintenancePath of ["ledger", "rollback"]) {
  test(`${maintenancePath}: effective TLS driver configuration`, async (t) => {
    const fixture = { ca: policyCa };
    for (const [name, host, query, expected] of [
      ["plain remote", "database.example", "", true],
      ["prefer", "database.example", "sslmode=prefer", true],
      ["require", "database.example", "sslmode=require", true],
      ["verify-full", "database.example", "sslmode=verify-full", true],
      ["verify-ca", "database.example", "sslmode=verify-ca", "chain"],
      ["disable", "database.example", "sslmode=disable", false],
      ["local hostname", "localhost", "", false],
      ["local IPv4", "127.0.0.1", "", false],
      ["local IPv6", "[::1]", "", false],
      ["explicit local TLS", "localhost", "sslmode=require", true],
      ["postgres negotiation", "database.example", "sslnegotiation=postgres", true],
      ["direct negotiation", "database.example", "sslnegotiation=direct", true],
      ["private CA", "database.example", `sslmode=verify-full&sslrootcert=${encodeURIComponent(fixture.ca)}`, true],
      ["chain-only private CA", "database.example", `sslmode=verify-ca&sslrootcert=${encodeURIComponent(fixture.ca)}`, "chain"],
      ["system roots", "database.example", "sslmode=verify-full&sslrootcert=system", true],
    ]) await t.test(name, async () => {
      const config = await driverConfig(maintenancePath, `postgresql://reader@${host}:5432/app?${query}`);
      const parsed = new URL(config.connectionString);
      for (const parameter of ["sslmode", "sslrootcert", "sslnegotiation"]) assert.equal(parsed.searchParams.has(parameter), false);
      assert.equal(parsed.hostname, host);
      if (expected === false) assert.equal(config.ssl, false);
      else {
        assert.equal(config.ssl.rejectUnauthorized, true);
        assert.equal(typeof config.ssl.checkServerIdentity, expected === "chain" ? "function" : "undefined");
        if (expected === "chain") assert.equal(config.ssl.checkServerIdentity(), undefined);
        assert.equal(config.ssl.ca, query.includes(encodeURIComponent(fixture.ca)) ? readFileSync(fixture.ca, "utf8") : undefined);
      }
      assert.equal(config.sslnegotiation, new URLSearchParams(query).get("sslnegotiation") ?? undefined);
      // pg parses the URL after the explicit options; assert its resulting policy too.
      assert.deepEqual(new pg.Client(config).connectionParameters.ssl, config.ssl);
    });
    for (const query of ["sslmode=allow", "sslmode=no-verify", "sslmode=require&sslmode=disable",
      "ssl=true", "sslcert=unused", "sslkey=unused", "sslpassword=unused",
      "sslnegotiation=unknown", "sslmode=disable&sslnegotiation=direct",
      "sslmode=require&sslrootcert=unused", "host=other.example"]) {
      await t.test(`rejects ${query}`, async () => {
        await assert.rejects(driverConfig(maintenancePath, `postgresql://reader@database.example/app?${query}`),
          { code: "DATABASE_URL_TLS_AMBIGUOUS" });
      });
    }
    await assert.rejects(driverConfig(maintenancePath, "invalid"), { code: "DATABASE_URL_TLS_AMBIGUOUS" });
  });
  test(`${maintenancePath}: real pg TLS authenticates chain and hostname`, { timeout: 20_000 }, async (t) => {
    if (!opensslAvailable) return t.skip("openssl unavailable; policy tables still run");
    const fixture = sharedCertificates();
    for (const [name, host, trusted, expectedStartup] of [
      ["trusted CA accepted", "localhost", true, true],
      ["wrong host refused", "127.0.0.1", true, false],
      ["untrusted CA refused", "localhost", false, false],
    ]) await t.test(name, async () => {
      let startup = false, sslRequests = 0;
      const sockets = new Set();
      const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => {}); // Negative TLS cases intentionally close sockets.
        socket.once("data", (packet) => {
          assert.equal(packet.readInt32BE(4), 80877103);
          sslRequests++;
          socket.write("S");
          const secure = new TLSSocket(socket, { isServer: true, secureContext: fixture.context });
          sockets.add(secure);
          secure.on("error", () => {}); // Certificate refusal is asserted on the client.
          secure.once("data", () => { startup = true; secure.destroy(); });
        });
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const url = new URL(`postgresql://reader@${host}:${server.address().port}/app?sslmode=verify-full`);
        if (trusted) url.searchParams.set("sslrootcert", fixture.ca);
        const config = await driverConfig(maintenancePath, url.toString());
        const client = new pg.Client({ ...config, connectionTimeoutMillis: 2_000 });
        try {
          // The fixture ends the connection after TLS and PostgreSQL startup.
          await assert.rejects(client.connect(), (error) => expectedStartup
            ? error.message === "Connection terminated unexpectedly"
            : error.code === (trusted ? "ERR_TLS_CERT_ALTNAME_INVALID" : "UNABLE_TO_VERIFY_LEAF_SIGNATURE"));
        } finally { await client.end(); }
        assert.equal(sslRequests, 1);
        assert.equal(startup, expectedStartup);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });
}
test("ledger connection failures omit driver identity and certificate details", async () => {
  class RefusingClient {
    async connect() { throw new Error("private certificate identity details"); }
    async end() {}
  }
  await assert.rejects(connectAndApplyLedgerRenames("postgresql://reader@database.example/app", { Client: RefusingClient }),
    { message: "Migration ledger rename preflight failed: Database maintenance connection failed (connection; DATABASE_CONNECTION)." });
});
test("trusted rollback copy resolves drivers from the workspace", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "cos-pinned-rollback-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "lib"));
  for (const file of ["neon-rehearsal-rollback.mjs", "schema-diff-guard.mjs", "lib/is-main.mjs", "lib/maintenance-database-policy.mjs"]) {
    cpSync(path.join("scripts", file), path.join(dir, file));
  }
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { createPgClient } = await import(process.env.COPIED_MODULE);
    const client = createPgClient("postgresql://reader@database.example/app");
    if (client.connectionParameters.ssl.rejectUnauthorized !== true) process.exit(1);
  `], { encoding: "utf8", env: { ...process.env, COPIED_MODULE: path.join(dir, "neon-rehearsal-rollback.mjs") } });
  assert.equal(output, "");
});
for (const maintenancePath of ["ledger", "rollback"]) {
  test(`${maintenancePath}: real main path gates all work on verified TLS`, { timeout: 20_000 }, async (t) => {
    if (!opensslAvailable) return t.skip("openssl unavailable; policy tables still run");
    const fixture = sharedCertificates();
    for (const [name, host, trusted, accepted] of [
      ["trusted success", "localhost", true, true],
      ["trusted wrong host", "127.0.0.1", true, false],
      ["untrusted refusal", "localhost", false, false],
    ]) await t.test(name, async () => {
      let startup = 0, queries = 0, prisma = 0, writes = 0;
      const files = new Map();
      const sockets = new Set();
      const server = net.createServer(socket => {
        sockets.add(socket); socket.on("error", () => {});
        socket.once("data", packet => {
          assert.equal(packet.readInt32BE(4), 80877103); socket.write("S");
          const secure = new TLSSocket(socket, { isServer: true, secureContext: fixture.context });
          sockets.add(secure); secure.on("error", () => {});
          secure.once("data", () => {
            startup++;
            secure.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]));
            secure.on("data", () => secure.end());
          });
        });
      });
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      class ReadOnlyClient extends pg.Client {
        constructor(options) { super({ ...options, connectionTimeoutMillis: 2_000 }); }
        async query(sql) {
          queries++;
          if (maintenancePath === "ledger") { assert.match(sql, /^(BEGIN|ROLLBACK|SELECT to_regclass)/); return { rows: [{ rel: null }] }; }
          assert.match(sql, /^\s*SELECT/i);
          return { rows: sql === PRISMA_MIGRATIONS_EXISTS_SQL ? [{ exists: true }]
            : sql === CATALOG_COLUMNS_SQL ? [{ table_name: "probe", column_name: "id" }] : [] };
        }
      }
      const url = new URL(`postgresql://reader@${host}:${server.address().port}/app?sslmode=verify-full`);
      if (trusted) url.searchParams.set("sslrootcert", fixture.ca);
      try {
        const action = maintenancePath === "ledger"
          ? () => connectAndApplyLedgerRenames(url.toString(), { Client: ReadOnlyClient })
          : () => rollbackMain(["capture", "--dir", path.join(fixtureDir, "never-written")], {
            env: { DATABASE_URL: url.toString() }, ClientImpl: ReadOnlyClient,
            log: () => {},
            runPrisma: args => {
              prisma++; assert.ok(args[1] === "pull" || args[1] === "diff");
              return { status: 0, stderr: "", stdout: args[1] === "pull"
                ? "model Probe { id Int @id }" : 'CREATE TABLE "Probe" ("id" INTEGER);' };
            },
            fsModule: {
              mkdirSync: () => { writes++; }, readdirSync: () => [],
              writeFileSync: (file, value) => { writes++; files.set(file, value); },
              readFileSync: file => { assert.ok(files.has(file)); return files.get(file); },
              existsSync: file => files.has(file),
            },
          });
        if (accepted) assert.deepEqual(await action(), maintenancePath === "ledger" ? [] : 0);
        else await assert.rejects(action, error => {
          const diagnostic = maintenancePath === "ledger" ? error.cause : error;
          assert.equal(diagnostic.category, "tls");
          assert.equal(diagnostic.code, trusted ? "ERR_TLS_CERT_ALTNAME_INVALID" : "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
          return true;
        });
        assert.equal(startup, accepted ? 1 : 0);
        assert.equal(queries, accepted ? (maintenancePath === "ledger" ? 3 : 9) : 0);
        assert.equal(prisma, accepted && maintenancePath === "rollback" ? 2 : 0);
        assert.equal(writes, accepted && maintenancePath === "rollback" ? 6 : 0);
        assert.equal(files.size, accepted && maintenancePath === "rollback" ? 5 : 0);
        assert.equal(existsSync(path.join(fixtureDir, "never-written")), false);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise(resolve => server.close(resolve));
      }
    });
  });
}
test("certificate fixtures contain no committed key material", () => {
  const files = execFileSync("git", ["ls-files", "scripts", "tests"], { encoding: "utf8" }).trim().split("\n");
  const marker = "-----BEGIN " + "PRIVATE KEY-----";
  for (const file of files) assert.equal(new RegExp(marker + "\\s+[A-Za-z0-9+/=\\s]{64,}-----END " + "PRIVATE KEY-----").test(readFileSync(file, "utf8")), false, file);
});
for (const consumer of ["ledger", "rollback", "dsar"]) {
  test(`${consumer}: credentials round-trip into pg without URL overrides`, async () => {
    for (const value of ["a@b", "a:b", "a/b", "a%b", "a b", "é用户", "%40", "%2F", "%25"]) {
      const url = new URL("postgresql://database.example/app");
      url.username = encodeURIComponent(value); url.password = encodeURIComponent(value);
      const config = await driverConfig(consumer, url.toString());
      const actual = new pg.Client(config).connectionParameters;
      assert.equal(actual.user, value); assert.equal(actual.password, value);
    }
  });
  test(`${consumer}: downgrade and malformed policies never construct a client`, async () => {
    for (const query of ["sslmode=no-verify", "ssl=true", "sslaccept=accept_invalid_certs", "sslmode=disable&sslmode=require", "uselibpqcompat=true", "password=x&password=y", "sslrootcert=x&sslrootcert=y"]) {
      await assert.rejects(driverConfig(consumer, `postgresql://reader@database.example/app?${query}`));
    }
    await assert.rejects(driverConfig(consumer, "postgresql://reader:%GG@database.example/app"));
  });
  test(`${consumer}: DNS and IP identities cannot be substituted`, async () => {
    for (const host of ["database.example", "203.0.113.5", "[2001:db8::5]"]) {
      const config = await driverConfig(consumer, `postgresql://reader@${host}/app?sslmode=verify-full`);
      const ssl = new pg.Client(config).ssl;
      const check = ssl.checkServerIdentity ?? (await import("node:tls")).checkServerIdentity;
      const identity = host.replace(/[\[\]]/g, "");
      assert.equal(check(identity, { subjectaltname: `${host.includes(":") || /^\d/.test(host) ? "IP Address" : "DNS"}:${identity}` }), undefined);
      assert.equal(check(identity, { subjectaltname: "DNS:wrong.example" }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
    }
  });
}
test("verifyFull uses the same DNS and IP identity policy", () => {
  for (const host of ["database.example", "203.0.113.5", "[2001:db8::5]"]) {
    const { ssl } = pgConfigForDatabaseUrl(`postgresql://reader@${host}/app`, {}, { verifyFull: true });
    assert.equal(ssl.rejectUnauthorized, true);
    assert.equal(typeof ssl.checkServerIdentity, "function");
    const identity = host.replace(/[\[\]]/g, "");
    assert.equal(ssl.checkServerIdentity("localhost", { subjectaltname: `${host === "database.example" ? "DNS" : "IP Address"}:${identity}` }), undefined);
    assert.equal(ssl.checkServerIdentity("localhost", { subjectaltname: "DNS:wrong.example" }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
  }
});
function maintenanceTestDirectory(t, prefix) {
  // Own the parent as well as the fixture; never depend on or remove shared .audit.
  const parent = mkdtempSync(path.resolve(".maintenance-tls-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return mkdtempSync(path.join(parent, prefix));
}
test("maintenance subprocess tests pass without a pre-existing audit directory", (t) => {
  const dir = mkdtempSync(path.resolve(".maintenance-tls-regression-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(path.resolve("scripts"), path.join(dir, "scripts"), "dir");
  assert.equal(existsSync(path.join(dir, ".audit")), false);
  const names = [
    "Prisma subprocesses receive verified TLS and intact credentials",
    "maintenance policy imports without dependencies from a non-repository cwd",
  ];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap",
    `--test-name-pattern=^(${names.join("|")})$`,
    path.resolve("scripts/maintenance-database-tls.test.mjs")], { cwd: dir, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const name of names) assert.ok(result.stdout.includes(` ${name}\n`), name);
  assert.match(result.stdout, /# pass 2\n/);
  assert.equal(existsSync(path.join(dir, ".audit")), false);
  assert.deepEqual(readdirSync(dir), ["scripts"]);
});
test("Prisma subprocesses receive verified TLS and intact credentials", (t) => {
  const dir = maintenanceTestDirectory(t, "prisma-tls-");
  const ca = path.join(dir, "root.pem"); writeFileSync(ca, rootCertificates[0]);
  for (const host of ["database.example", "203.0.113.5", "[2001:db8::5]"]) {
    for (const query of ["", "sslmode=verify-full", `sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`]) {
      const input = new URL(`postgresql://${host}/app?${query}`);
      input.username = encodeURIComponent("a@é%40"); input.password = encodeURIComponent("b:/ %25");
      for (const args of [["db", "pull", "--print"], ["migrate", "diff", "--from-config-datasource", "--to-empty", "--script"], ["db", "execute", "--file", "rollback.sql"]]) {
        let call;
        const run = createPrismaRunner({ env: { DATABASE_URL: input.toString() }, spawnImpl: (...values) => { call = values; return { status: 0 }; } });
        run(args);
        assert.deepEqual(call[1], args);
        const url = new URL(call[2].env.DATABASE_URL);
        assert.equal(decodeURIComponent(url.username), "a@é%40"); assert.equal(decodeURIComponent(url.password), "b:/ %25");
        assert.equal(url.hostname, host); assert.equal(url.searchParams.get("sslmode"), "require");
        assert.equal(url.searchParams.get("sslaccept"), "strict");
        assert.equal(url.searchParams.get("sslcert"), query.includes("sslrootcert") ? ca : null);
        assert.equal(url.searchParams.has("sslrootcert"), false);
      }
    }
  }
  for (const input of ["invalid", "postgresql://reader:%GG@database.example/app", ...["sslmode=disable", "sslmode=verify-ca", "sslaccept=accept_invalid_certs", "sslmode=require&sslmode=disable", "host=elsewhere", "sslnegotiation=direct", "sslrootcert=missing"].map(q => `postgresql://reader@database.example/app?${q}`)]) {
    let spawned = false;
    assert.throws(() => createPrismaRunner({ env: { DATABASE_URL: input }, spawnImpl: () => { spawned = true; } })(["db", "execute", "--file", "rollback.sql"]));
    assert.equal(spawned, false);
  }
});
test("connection diagnostics preserve only safe classifications and sanitized causes", () => {
  for (const [code, category] of [["28P01", "authentication"], ["28000", "authentication"], ["3D000", "database_missing"], ["ENOTFOUND", "dns"], ["EAI_AGAIN", "dns"], ["ECONNREFUSED", "refused"], ["ETIMEDOUT", "timeout"], ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"], ["CERT_HAS_EXPIRED", "tls"], ["ERR_TLS_UNKNOWN", "tls"], ["invented-sensitive-value", "connection"]]) {
    const raw = Object.assign(new Error("private peer material and credentials"), { code, cert: { raw: "certificate contents" } });
    const error = safeDatabaseConnectionError(raw);
    assert.equal(error.category, category); assert.equal(error.cause.category, category);
    if (category !== "connection" && code !== "ERR_TLS_UNKNOWN") assert.equal(error.code, code);
    const printed = inspect(error); assert.doesNotMatch(printed, /private peer|credentials|certificate contents|invented-sensitive/);
    assert.notEqual(error.cause, raw);
  }
  assert.equal(safeDatabaseConnectionError(new Error("timeout expired")).category, "timeout");
  assert.equal(safeDatabaseConnectionError(new Error("Connection terminated due to connection timeout")).category, "timeout");
});
test("maintenance policy imports without dependencies from a non-repository cwd", (t) => {
  const dir = maintenanceTestDirectory(t, "import-tls-");
  mkdirSync(path.join(dir, "node_modules/pg"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), "{}");
  writeFileSync(path.join(dir, "node_modules/pg/index.js"), 'throw new Error("unexpected cwd driver");');
  const modulePath = path.resolve("scripts/lib/maintenance-database-policy.mjs");
  execFileSync(process.execPath, ["--input-type=module", "-e", `const { registerHooks } = await import("node:module"); const hook = registerHooks({ load(url, context, next) { if (url.endsWith("/neon-rehearsal-rollback.mjs")) throw Error("production imported rollback CLI"); return next(url, context); } }); await import(${JSON.stringify(modulePath)}); for (const name of ["build", "apply-production-migrations", "build-disposable-stamp-guard", "dsar-index-validity", "migration-ledger-renames"]) await import(${JSON.stringify(path.resolve("scripts"))} + "/" + name + ".mjs"); hook.deregister(); const { createPgClient } = await import(${JSON.stringify(path.resolve("scripts/neon-rehearsal-rollback.mjs"))}); if (!createPgClient("postgresql://reader@database.example/app").connectionParameters.ssl.rejectUnauthorized) process.exit(1);`], { cwd: dir });
  const source = readFileSync(modulePath, "utf8");
  assert.doesNotMatch(source, /from ["'](?!node:)|createRequire|process\.cwd/);
});
test("ledger and rollback preserve safe connect diagnostics before any work", async () => {
  for (const code of ["28P01", "3D000", "ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
    for (const consumer of ["ledger", "rollback"]) {
      let ended = 0;
      const url = "postgresql://reader@database.example/app";
      class RefusingClient {
        async connect() { throw Object.assign(new Error(url + " peer material"), { code }); }
        async query() { assert.fail("connection failure reached a query"); }
        async end() { ended++; }
      }
      const action = consumer === "ledger"
        ? () => connectAndApplyLedgerRenames(url, { Client: RefusingClient })
        : () => rollbackMain(["capture"], { env: { DATABASE_URL: url }, ClientImpl: RefusingClient,
          runPrisma: () => assert.fail("connection failure reached Prisma") });
      await assert.rejects(action, error => {
        const diagnostic = consumer === "ledger" ? error.cause : error;
        assert.equal(diagnostic.code, code); assert.equal(diagnostic.cause.code, code);
        assert.ok(!inspect(error).includes(url)); assert.doesNotMatch(inspect(error), /peer material/);
        return true;
      });
      assert.equal(ended, 1);
    }
  }
});
test("Prisma-only strict parameters survive build and apply pg consumers", async () => {
  for (const query of ["sslaccept=strict", "uselibpqcompat=false", "sslaccept=strict&uselibpqcompat=false", "sslmode=verify-full&uselibpqcompat=true"]) {
    for (const consumer of ["ledger", "dsar"]) {
      const config = await driverConfig(consumer, `postgresql://reader@database.example/app?${query}`);
      assert.equal(new pg.Client(config).ssl.rejectUnauthorized, true);
      assert.doesNotMatch(config.connectionString, /sslaccept|uselibpqcompat/);
    }
  }
  for (const query of ["sslaccept=strict&sslaccept=strict", "sslaccept=invalid", "uselibpqcompat=maybe", "uselibpqcompat=false&uselibpqcompat=true", "sslmode=require&uselibpqcompat=true"]) {
    for (const consumer of ["ledger", "dsar"]) await assert.rejects(driverConfig(consumer, `postgresql://reader@database.example/app?${query}`));
  }
});
test("TLS-only selection ignores target defaults and does not read certificate files", async () => {
  const { sslForDatabaseUrl } = await import("./lib/maintenance-database-policy.mjs");
  const old = process.env.PGPORT; process.env.PGPORT = "invalid";
  try {
    assert.equal(sslForDatabaseUrl("postgresql://database.example?sslmode=verify-full&sslrootcert=missing").rejectUnauthorized, true);
    assert.throws(() => pgConfigForDatabaseUrl("postgresql://database.example"));
    assert.throws(() => pgConfigForDatabaseUrl("postgresql://reader@database.example/app"));
  } finally { if (old === undefined) delete process.env.PGPORT; else process.env.PGPORT = old; }
});
test("sanitized TLS failures remain safe and classified on repeated wrapping", () => {
  const safe = safeDatabaseConnectionError(Object.assign(new Error("private peer"), { code: "CERT_REVOKED" }));
  assert.equal(safe.code, "DATABASE_TLS"); assert.equal(safeDatabaseConnectionError(safe), safe);
});
test("rollback validates both dialects before construction or injected connection", async () => {
  for (const command of ["capture", "rollback"]) for (const query of ["sslmode=disable", "sslmode=verify-ca", "sslnegotiation=direct", "sslmode=bogus", "user=x&user=y"]) {
    let calls = 0;
    class Spy { constructor() { calls++; } async connect() { calls++; } async query() { calls++; } async end() {} }
    const env = { DATABASE_URL: `postgresql://reader@database.example/app?${query}` };
    for (const deps of [{ ClientImpl: Spy }, { connect: async () => { calls++; return new Spy(); } }]) {
      await assert.rejects(rollbackMain([command], { ...deps, env, runPrisma: () => { throw new Error("unexpected Prisma"); } }));
      assert.equal(calls, 0);
    }
  }
});
test("initializer sanitizes failed TLS connect and ends exactly once", async (t) => {
  const { readPrismaMigrationLedger } = await import("./neon-rehearsal-initialize.mjs");
  const dir = maintenanceTestDirectory(t, "initializer-connect-");
  mkdirSync(path.join(dir, "node_modules/pg"), { recursive: true });
  const sentinel = path.join(dir, "ended");
  writeFileSync(path.join(dir, "node_modules/pg/index.js"), `module.exports.Client = class { async connect() { throw Object.assign(new Error("private connection details"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }); } async query() { throw new Error("unexpected query"); } async end() { require("node:fs").appendFileSync(${JSON.stringify(sentinel)}, "end"); } };`);
  await assert.rejects(readPrismaMigrationLedger("postgresql://reader@database.example/app?sslmode=verify-full", dir), error => {
    assert.equal(error.code, "ERR_TLS_CERT_ALTNAME_INVALID"); assert.equal(error.category, "tls");
    assert.doesNotMatch(inspect(error), /private connection|database\.example/); return true;
  });
  assert.equal(readFileSync(sentinel, "utf8"), "end");
  writeFileSync(path.join(dir, "node_modules/pg/index.js"), 'module.exports.Client = class { async connect() {} async query() { return { rows: [] }; } async end() { throw Object.assign(new Error("private cleanup"), { code: "ECONNRESET" }); } };');
  const script = `const {readPrismaMigrationLedger} = await import(${JSON.stringify(path.resolve("scripts/neon-rehearsal-initialize.mjs"))}); await readPrismaMigrationLedger("postgresql://reader@database.example/app?sslmode=verify-full", ${JSON.stringify(dir)});`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /ECONNRESET/); assert.doesNotMatch(result.stderr, /private cleanup/);
});
test("production apply translates deploy and both diff subprocesses before any database work", async () => {
  const { applyProductionMigrations } = await import("./apply-production-migrations.mjs");
  for (const query of ["sslmode=require", "sslaccept=strict", "uselibpqcompat=false"]) {
    const calls = [];
    await applyProductionMigrations({ databaseUrl: `postgresql://reader@ep-synthetic.neon.tech/app?${query}`, allowNonProductionHost: true,
      renameLedger: async () => {}, verifyIndexes: async () => {}, runCommand: async (_bin, args, url) => { calls.push(args.slice(0, 2)); const parsed = new URL(url); assert.equal(parsed.searchParams.get("sslaccept"), "strict"); assert.equal(parsed.searchParams.get("sslmode"), "require"); return { code: 0, stdout: "", stderr: "" }; } });
    assert.deepEqual(calls, [["migrate", "diff"], ["migrate", "deploy"], ["migrate", "diff"]]);
  }
  for (const query of ["sslmode=disable", "sslmode=verify-ca", "sslaccept=invalid", "sslmode=require&sslmode=disable", "user=x&user=y"]) {
    let work = 0;
    await assert.rejects(applyProductionMigrations({ databaseUrl: `postgresql://reader@ep-synthetic.neon.tech/app?${query}`, allowNonProductionHost: true, renameLedger: async () => { work++; }, runCommand: async () => { work++; throw new Error("unexpected spawn"); } }));
    assert.equal(work, 0);
  }
});
test("stamp translation uses the shared validated root certificate and target policy", async () => {
  const { productionPrismaDatabaseUrl } = await import("./build-disposable-stamp-guard.mjs");
  const input = `postgresql://reader@database.example/app?sslmode=verify-full&sslrootcert=${encodeURIComponent(path.relative(process.cwd(), policyCa))}`;
  assert.equal(productionPrismaDatabaseUrl(input), prismaDatabaseUrl(input));
  for (const suffix of ["&sslaccept=invalid", "&user=x&user=y", "&sslmode=require"]) assert.throws(() => productionPrismaDatabaseUrl(input + suffix));
});
test("shared stamp and initializer translations accept and refuse the same strict URL table", async (t) => {
  const { readPrismaMigrationLedger } = await import("./neon-rehearsal-initialize.mjs");
  const { productionPrismaDatabaseUrl } = await import("./build-disposable-stamp-guard.mjs");
  const dir = maintenanceTestDirectory(t, "dialect-table-"); mkdirSync(path.join(dir, "node_modules/pg"), { recursive: true });
  writeFileSync(path.join(dir, "node_modules/pg/index.js"), 'module.exports.Client = class { constructor(c) { if(!c.ssl.rejectUnauthorized) throw Error("unverified"); } async connect() {} async query() { return { rows: [] }; } async end() {} };');
  for (const query of ["", "&sslaccept=strict", "&uselibpqcompat=false", `&sslrootcert=${encodeURIComponent(path.relative(process.cwd(), policyCa))}`]) {
    const url = `postgresql://reader@database.example/app?sslmode=verify-full${query}`;
    assert.equal(productionPrismaDatabaseUrl(url), prismaDatabaseUrl(url)); assert.deepEqual(await readPrismaMigrationLedger(url, dir), []);
  }
  for (const query of ["&sslaccept=invalid", "&user=x&user=y", "&sslmode=require", "&sslrootcert=missing"]) {
    const url = `postgresql://reader@database.example/app?sslmode=verify-full${query}`;
    assert.throws(() => prismaDatabaseUrl(url)); assert.throws(() => productionPrismaDatabaseUrl(url)); await assert.rejects(readPrismaMigrationLedger(url, dir));
  }
});
