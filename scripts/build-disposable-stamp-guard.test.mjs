/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";
import { test, beforeEach, afterEach } from "node:test";
import pg from "pg";
import { assertProductionDatabaseNotStamped, createDefaultStampClient, productionPrismaDatabaseUrl } from "./build-disposable-stamp-guard.mjs";
import { pgConfigForDatabaseUrl } from "./migration-ledger-renames.mjs";
const envNames = ["PGSSLNEGOTIATION", "PGSSLMODE", "PGSSLROOTCERT", "PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGUSER", "PGSERVICE", "PGOPTIONS", "NODE_TLS_REJECT_UNAUTHORIZED"];
let original;
const isAmbient = (name) => name.startsWith("PG") || envNames.includes(name);
beforeEach(() => { original = { ...process.env }; Object.keys(process.env).filter(isAmbient).forEach((name) => delete process.env[name]); });
afterEach(() => {
  Object.keys(process.env).filter(isAmbient).forEach((name) => delete process.env[name]);
  Object.keys(original).filter(isAmbient).forEach((name) => { process.env[name] = original[name]; });
});
async function effectiveDefaultStampConfig(databaseUrl) {
  const prisma = await createDefaultStampClient(databaseUrl);
  const adapter = await prisma._engineConfig.adapter.connect();
  try {
    const pool = adapter.underlyingDriver();
    const client = new pool.Client(pool.options);
    return { ...client.connectionParameters, ssl: client.ssl, poolOptions: pool.options };
  } finally { await adapter.dispose(); await prisma.$disconnect(); }
}
const urlFor = (suffix) => `postgresql://${suffix}${suffix.includes("?") ? "&" : "?"}sslmode=verify-full`;
test("connection target matches the application or refuses before client loading", async (t) => {
  const target = ({ host, port, database, user }) => ({ host, port, database, user });
  for (const [name, suffix, accepted] of [
    ["explicit path", "reader@database.example:5432/app", true],
    ["absent path", "reader@database.example", false], ["root path", "reader@database.example/", false],
    ["conflicting users", "authority@database.example/app?user=app", false],
    ["matching users", "reader@database.example/app?user=reader", true],
    ["query user only", "database.example/app?user=reader", false],
    ["encoded names", "read%20role@database.example/app%20data?user=read%20role", true],
    ["encoded slash differs across drivers", "reader@database.example/app%2Fpart", false],
    ["encoded question mark differs across drivers", "reader@database.example/app%3Fpart", false],
    ["encoded hash differs across drivers", "reader@database.example/app%23part", false],
    ["multi-segment database path", "reader@database.example/app/part", false],
    ["literal encoded slash name", "reader@database.example/app%252Fpart", true],
    ["query port only", "reader@database.example/app?port=6543", false],
    ["default query port", "reader@database.example/app?port=5432", true],
    ["matching explicit port", "reader@database.example:6543/app?port=6543", true],
    ["conflicting ports", "reader@database.example:5432/app?port=6543", false],
    ["repeated users", "reader@database.example/app?user=other&user=reader", false],
  ]) await t.test(name, async () => {
    const url = urlFor(suffix);
    if (accepted) assert.deepEqual(target(await effectiveDefaultStampConfig(url)), target(new pg.Client({ connectionString: url })));
    else await assert.rejects(createDefaultStampClient(url), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
  });
});
test("production connection policy refuses every ambiguous input before client loading", async (t) => {
  for (const [name, suffix, code] of [
    ["weak TLS", "reader@database.example/app?sslmode=require", "STAMP_TLS_READ_FAILED"],
    ["prefer TLS", "reader@database.example/app?sslmode=prefer", "STAMP_TLS_READ_FAILED"],
    ["no hostname verification", "reader@database.example/app?sslmode=verify-ca", "STAMP_TLS_READ_FAILED"],
    ["disabled TLS", "reader@localhost/app?sslmode=disable", "STAMP_TLS_READ_FAILED"],
    ["omitted TLS", "reader@database.example/app", "STAMP_TLS_READ_FAILED"],
    ["unsupported parameter", "reader@database.example/app?sslmode=verify-full&unknown=value", "STAMP_PARAMETER_UNSUPPORTED"],
    ["ambiguous parameter", "reader@database.example/app?sslmode=verify-full&sslmode=verify-full", "STAMP_PARAMETER_UNSUPPORTED"],
    ["alternate schema", "reader@database.example/app?sslmode=verify-full&schema=shadow", "DATABASE_URL_TARGET_AMBIGUOUS"],
    ["conflicting host", "reader@localhost/app?sslmode=verify-full&host=database.example", "STAMP_TLS_READ_FAILED"],
    ["encoded host", "reader@%6c%6f%63%61%6c%68%6f%73%74/app?sslmode=verify-full", "STAMP_TLS_READ_FAILED"],
    ["socket host", "reader@/app?sslmode=verify-full&host=database.example", "DATABASE_URL_TARGET_AMBIGUOUS"],
    ["TLS override", "reader@database.example/app?sslmode=verify-full&ssl=0", "STAMP_PARAMETER_UNSUPPORTED"],
    ["invalid negotiation", "reader@database.example/app?sslmode=verify-full&sslnegotiation=invalid", "STAMP_TLS_READ_FAILED"],
  ]) await t.test(name, async () => {
    let loaded = false;
    await assert.rejects(createDefaultStampClient(`postgresql://${suffix}`, { loadPrismaClient: async () => { loaded = true; } }),
      (error) => error.code === code && !/database\.example|reader|value/.test(error.message));
    assert.equal(loaded, false);
  });
});
test("ambient libpq settings cannot weaken TLS or redirect stamp clients", async () => {
  for (const name of envNames) {
    process.env[name] = name === "NODE_TLS_REJECT_UNAUTHORIZED" ? "0" : "override";
    await assert.rejects(createDefaultStampClient(urlFor("reader@database.example:5432/app")), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
    delete process.env[name];
  }
});
test("stamp and ledger preserve TLS negotiation only for TLS connections", async () => {
  for (const sslnegotiation of ["direct", "postgres"]) {
    const url = urlFor(`reader@database.example/app?sslnegotiation=${sslnegotiation}`);
    if (sslnegotiation === "postgres") assert.equal((await effectiveDefaultStampConfig(url)).poolOptions.sslnegotiation, sslnegotiation);
    else await assert.rejects(createDefaultStampClient(url), { code: "STAMP_TLS_READ_FAILED" });
    assert.equal(new pg.Client(pgConfigForDatabaseUrl(url)).sslNegotiation, sslnegotiation);
  }
});
test("stamp and ledger clients use the effective host and requested TLS policy", async () => {
  for (const host of ["database.example", "localhost", "127.0.0.1", "[::1]"]) {
    if (host === "127.0.0.1" || host === "[::1]") {
      await assert.rejects(createDefaultStampClient(urlFor(`reader@${host}/app`)), { code: "STAMP_TLS_READ_FAILED" });
      continue;
    }
    const config = await effectiveDefaultStampConfig(urlFor(`reader@${host}/app?query_timeout=60000&statement_timeout=60000`));
    assert.equal(config.ssl.rejectUnauthorized, true);
    assert.equal(typeof config.ssl.checkServerIdentity, "function");
    for (const name of ["connectionTimeoutMillis", "statement_timeout", "query_timeout"]) assert.equal(config.poolOptions[name], 10_000);
    assert.equal(Number(config.statement_timeout), 10_000); assert.equal(Number(config.query_timeout), 10_000);
  }
  // Omitted loopback TLS stays disabled; explicit require verifies certificates.
  assert.equal(new pg.Client(pgConfigForDatabaseUrl("postgresql://reader@localhost/app")).ssl, false);
  assert.deepEqual(new pg.Client(pgConfigForDatabaseUrl("postgresql://reader@database.example/app?sslmode=require")).ssl, { rejectUnauthorized: true });
});
test("verified real pg clients load a private sslrootcert CA", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "cos-ca-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const caPath = path.join(directory, "ca.pem"); const ca = rootCertificates[0]; await writeFile(caPath, ca);
  const url = new URL(urlFor("reader@database.example/app")); url.searchParams.set("sslrootcert", caPath);
  assert.equal((await effectiveDefaultStampConfig(url.toString())).ssl.ca, ca);
});
test("sslrootcert fails closed when it cannot be used safely", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "cos-ca-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, material] of [
    ["empty file", ""],
    ["non-certificate text", "not a certificate"],
    ["trailing material", rootCertificates[0] + "invalid trailing material"],
    ["two-certificate bundle", `${rootCertificates[0]}\n${rootCertificates[1]}`],
  ]) {
    const caPath = path.join(directory, "ca.pem"); await writeFile(caPath, material);
    const url = new URL(urlFor("reader@database.example/app")); url.searchParams.set("sslrootcert", caPath);
    await t.test(`${name}: stamp reader`, () => assert.rejects(createDefaultStampClient(url.toString()), { code: "STAMP_TLS_READ_FAILED" }));
    await t.test(`${name}: Prisma CLI URL`, () => assert.throws(() => productionPrismaDatabaseUrl(url.toString()), { code: "STAMP_TLS_READ_FAILED" }));
  }
  const url = new URL(urlFor("reader@database.example/app")); url.searchParams.set("sslrootcert", directory);
  await assert.rejects(createDefaultStampClient(url.toString()), { code: "STAMP_TLS_READ_FAILED" });
});
test("production TLS parameter matrix agrees across stamp, application and CLI or refuses", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "cos-ca-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const caPath = path.join(directory, "ca.pem"), ca = rootCertificates[0];
  await writeFile(caPath, ca);
  const refusal = {
    code: "STAMP_TLS_READ_FAILED",
    message: "[disposable-stamp] STAMP_TLS_READ_FAILED: Refusing build. TLS certificate verification or configuration failed; require sslmode=verify-full.",
  };
  for (const mode of [null, "disable", "prefer", "require", "verify-ca", "verify-full", "allow", "no-verify"])
    for (const root of [null, caPath, "system"])
      for (const negotiation of [null, "postgres", "direct"]) {
        const url = new URL("postgresql://reader@database.example/app");
        if (mode !== null) url.searchParams.set("sslmode", mode);
        if (root !== null) url.searchParams.set("sslrootcert", root);
        if (negotiation !== null) url.searchParams.set("sslnegotiation", negotiation);
        if (mode !== "verify-full" || root === "system" || negotiation === "direct") {
          let loaded = false;
          await assert.rejects(createDefaultStampClient(url.toString(), { loadPrismaClient: async () => { loaded = true; } }), refusal);
          assert.equal(loaded, false);
          if (root === "system" || negotiation === "direct") assert.throws(() => productionPrismaDatabaseUrl(url.toString()), refusal);
          continue;
        }
        const stamp = await effectiveDefaultStampConfig(url.toString());
        const application = new pg.Client({ connectionString: url.toString() });
        const cli = new URL(productionPrismaDatabaseUrl(url.toString()));
        assert.equal(stamp.ssl.rejectUnauthorized, true);
        assert.notEqual(application.ssl.rejectUnauthorized, false);
        assert.equal(stamp.ssl.ca, root ? ca : undefined);
        assert.equal(application.ssl.ca, stamp.ssl.ca);
        assert.equal(application.ssl.checkServerIdentity, undefined);
        assert.equal(application.sslNegotiation, "postgres");
        assert.equal(stamp.sslnegotiation ?? "postgres", "postgres");
        assert.equal(cli.searchParams.get("sslmode"), "require");
        assert.equal(cli.searchParams.get("sslaccept"), "strict");
        assert.equal(cli.searchParams.get("sslcert"), root);
        assert.equal(cli.searchParams.has("sslrootcert"), false);
        assert.equal(cli.searchParams.get("sslnegotiation"), negotiation);
      }
});
test("explicit ledger TLS modes retain application certificate verification including loopback", () => {
  for (const host of ["database.example", "localhost", "127.0.0.1", "[::1]"])
    for (const mode of ["prefer", "require", "verify-full"]) {
      const url = `postgresql://reader@${host}/app?sslmode=${mode}`;
      const application = new pg.Client({ connectionString: url });
      const ledger = new pg.Client(pgConfigForDatabaseUrl(url));
      assert.notEqual(application.ssl, false);
      assert.notEqual(application.ssl.rejectUnauthorized, false);
      assert.deepEqual(ledger.ssl, {
        rejectUnauthorized: true,
        ...(["127.0.0.1", "[::1]"].includes(host) ? { checkServerIdentity: ledger.ssl.checkServerIdentity } : {}),
      });
      if (["127.0.0.1", "[::1]"].includes(host)) {
        assert.equal(ledger.ssl.checkServerIdentity("localhost", { subjectaltname: `IP Address:${host.replace(/[\[\]]/g, "")}` }), undefined);
        assert.equal(ledger.ssl.checkServerIdentity("localhost", { subjectaltname: "DNS:localhost" }).code, "ERR_TLS_CERT_ALTNAME_INVALID");
      }
    }
});
test("stamp reader refuses transport failures through the real Prisma adapter", async (t) => {
  for (const [name, secure, event, code, expected] of [
    ["handshake reset", false, "error", "ECONNRESET", "STAMP_CONNECTION_FAILED"],
    ["post-handshake reset", true, "error", "ECONNRESET", "STAMP_CONNECTION_FAILED"],
    ["clean handshake close", false, "end", undefined, "STAMP_CONNECTION_FAILED"],
    ["handshake timeout", false, "error", "ETIMEDOUT", "STAMP_TIMEOUT"],
    ["invalid certificate", false, "error", "CERT_HAS_EXPIRED", "STAMP_TLS_READ_FAILED"],
  ]) await t.test(name, async () => {
    const createClient = (url) => createDefaultStampClient(url, { loadPrismaClient: async () => {
      const { createPrismaClient } = await import("./lib/prisma-client.mjs");
      return { createPrismaClient: (connectionString, config) => createPrismaClient(connectionString, {
        ...config, Client: class extends pg.Client {
          constructor(options) {
            super(options); this.connection.startup = () => {};
            this.connection.connect = () => queueMicrotask(() => {
              this.connection.emit("sslconnect");
              if (secure) this.connection.stream.emit("secureConnect");
              this.connection.emit(event, Object.assign(new Error("read failed"), { code }));
            });
          }
        },
      }) };
    } });
    await assert.rejects(assertProductionDatabaseNotStamped(urlFor("reader@database.example/app"), createClient), { code: expected });
  });
});
test("default stamp client reports dependency loading failures without leaking details", async () => {
  await assert.rejects(createDefaultStampClient(urlFor("reader@localhost/app"), {
    loadPrismaClient: async () => { throw new Error("sensitive dependency location"); },
  }), (error) => error.code === "STAMP_CLIENT_LOAD_FAILED" && !/sensitive/.test(error.message));
});

test("production refuses IP hosts whose application identity checks differ", async () => {
  const certificate = { subject: { CN: "localhost" }, subjectaltname: "DNS:localhost" };
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const url = urlFor(`reader@${host}/app`);
    if (host === "localhost") {
      const { ssl } = await effectiveDefaultStampConfig(url);
      assert.equal(ssl.checkServerIdentity("localhost", certificate), undefined);
    } else {
      let loaded = false;
      await assert.rejects(createDefaultStampClient(url, { loadPrismaClient: async () => { loaded = true; } }), { code: "STAMP_TLS_READ_FAILED" });
      assert.equal(loaded, false);
      assert.throws(() => productionPrismaDatabaseUrl(url), { code: "STAMP_TLS_READ_FAILED" });
    }
  }
});

test("production stamp accepts strict Prisma flags and refuses identity bypasses before loading", async () => {
  for (const query of ["sslaccept=strict", "uselibpqcompat=false", "uselibpqcompat=true"]) {
    const config = await effectiveDefaultStampConfig(`postgresql://reader@database.example/app?sslmode=verify-full&${query}`);
    assert.equal(config.ssl.rejectUnauthorized, true);
  }
  for (const query of ["sslaccept=accept_invalid_certs", "sslaccept=strict&sslaccept=strict", "uselibpqcompat=maybe", "uselibpqcompat=false&uselibpqcompat=true"]) {
    let loaded = false;
    await assert.rejects(createDefaultStampClient(`postgresql://reader@database.example/app?sslmode=verify-full&${query}`, { loadPrismaClient: async () => { loaded = true; } }));
    assert.equal(loaded, false);
  }
});
