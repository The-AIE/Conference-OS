/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import pg from "pg";
import { assertProductionDatabaseNotStamped, createDefaultStampClient } from "./build-disposable-stamp.mjs";
import { pgConfigForDatabaseUrl } from "./migration-ledger-renames.mjs";

async function effectiveDefaultStampConfig(databaseUrl) {
  const prisma = await createDefaultStampClient(databaseUrl);
  const adapter = await prisma._engineConfig.adapter.connect();
  try {
    const pool = adapter.underlyingDriver();
    const client = new pool.Client(pool.options);
    return { database: client.database, host: client.host, options: client.connectionParameters.options,
      poolOptions: pool.options, port: client.port, queryTimeout: client.connectionParameters.query_timeout,
      ssl: client.ssl, sslnegotiation: client.sslNegotiation, statementTimeout: client.connectionParameters.statement_timeout, user: client.user };
  } finally {
    await adapter.dispose();
    await prisma.$disconnect();
  }
}
function effectiveLedgerConfig(databaseUrl) {
  const client = new pg.Client(pgConfigForDatabaseUrl(databaseUrl, {
    connectionTimeoutMillis: 10_000,
  }));
  return { database: client.database, host: client.host, options: client.connectionParameters.options,
    port: client.port, ssl: client.ssl, sslnegotiation: client.sslNegotiation, user: client.user };
}
function tlsSummary(ssl) {
  if (ssl === false) return false;
  return { rejectUnauthorized: ssl.rejectUnauthorized, hostnameValidation: ssl.checkServerIdentity === undefined };
}
test("stamp and ledger preserve TLS negotiation only for TLS connections", async () => {
  for (const sslnegotiation of ["direct", "postgres"]) {
    for (const [host, sslmode, expected] of [
      ["database.example", "verify-full", sslnegotiation],
      ["database.example", "disable", "postgres"],
      ["localhost", "require", "postgres"],
    ]) {
      const url = new URL(`postgresql://${host}/app`);
      url.searchParams.set("sslmode", sslmode);
      url.searchParams.set("sslnegotiation", sslnegotiation);
      if (sslnegotiation === "direct" && (host === "localhost" || sslmode === "disable")) {
        assert.throws(() => pgConfigForDatabaseUrl(url.toString()), { code: "DATABASE_URL_TLS_AMBIGUOUS" });
        continue;
      }
      assert.equal(Object.hasOwn(pgConfigForDatabaseUrl(url.toString()), "sslnegotiation"), true);
      assert.equal(effectiveLedgerConfig(url.toString()).sslnegotiation, expected);
      assert.equal((await effectiveDefaultStampConfig(url.toString())).sslnegotiation, expected);
    }
  }
});
test("ambient libpq settings cannot weaken TLS or redirect stamp clients", async (t) => {
  const names = ["PGSSLNEGOTIATION", "PGSSLMODE", "PGSSLROOTCERT", "PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGUSER", "PGSERVICE", "PGOPTIONS"];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => names.forEach((name) => original[name] === undefined ? delete process.env[name] : process.env[name] = original[name]));
  await t.test("invalid effective negotiation refuses synchronously", () => {
    for (const value of ["prefer", "DIRECT", "", "direct"]) {
      process.env.PGSSLNEGOTIATION = value;
      assert.throws(() => pgConfigForDatabaseUrl(`postgresql://right@database.example/app?sslmode=${value === "direct" ? "disable" : "verify-full"}`),
        (error) => error.code === "DATABASE_URL_TLS_AMBIGUOUS" && error.message === "DATABASE_URL TLS policy is ambiguous because of the sslnegotiation parameter. Refusing to connect.");
    }
  });
  await t.test("ambient target and TLS values are pinned", async () => {
    Object.assign(process.env, { PGSSLNEGOTIATION: "postgres", PGSSLMODE: "disable", PGSSLROOTCERT: "/wrong/ca.pem",
      PGHOST: "wrong.example", PGHOSTADDR: "192.0.2.9", PGPORT: "6543", PGDATABASE: "wrong", PGUSER: "wrong",
      PGSERVICE: "wrong", PGOPTIONS: "-c search_path=shadow" });
    const databaseUrl = "postgresql://right@database.example/app?sslmode=verify-full";
    const config = effectiveLedgerConfig(databaseUrl);
    const stamp = await effectiveDefaultStampConfig(databaseUrl);
    const target = { host: "database.example", port: 5432, database: "app", user: "right", ssl: { rejectUnauthorized: true, hostnameValidation: true }, sslnegotiation: "postgres" };
    const select = (value) => ({ host: value.host, port: value.port, database: value.database, user: value.user, ssl: tlsSummary(value.ssl), sslnegotiation: value.sslnegotiation });
    assert.deepEqual(select(config), target);
    assert.deepEqual(select(stamp), target);
    assert.equal(config.options, "-c search_path=shadow");
    assert.equal(stamp.options, "-c search_path=shadow");
    const defaults = effectiveLedgerConfig("postgresql://database.example?sslmode=verify-full");
    assert.deepEqual({ database: defaults.database, user: defaults.user }, { database: pg.defaults.user, user: pg.defaults.user });
    const stampDefaults = await effectiveDefaultStampConfig("postgresql://database.example?sslmode=verify-full");
    assert.deepEqual({ database: stampDefaults.database, user: stampDefaults.user }, { database: pg.defaults.user, user: pg.defaults.user });
    const defaultUser = pg.defaults.user; pg.defaults.user = undefined;
    try {
      assert.throws(
        () => pgConfigForDatabaseUrl("postgresql://database.example?sslmode=verify-full"),
        (error) => error.code === "DATABASE_URL_TARGET_AMBIGUOUS" && error.message === "DATABASE_URL target is ambiguous because no default user is available. Refusing to connect.",
      );
      await assert.rejects(effectiveDefaultStampConfig("postgresql://database.example?sslmode=verify-full"), { code: "DATABASE_URL_TARGET_AMBIGUOUS" });
    } finally { pg.defaults.user = defaultUser; }
    process.env.PGSSLNEGOTIATION = "invalid";
    assert.equal(effectiveLedgerConfig("postgresql://right@database.example/app?sslmode=verify-full&sslnegotiation=postgres").sslnegotiation, "postgres");
  });
});
test("connection target matches the application or refuses before client loading", async (t) => {
  const names = ["PGDATABASE", "PGUSER", "PGPORT"];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => names.forEach((name) => original[name] === undefined ? delete process.env[name] : process.env[name] = original[name]));
  const target = ({ host, port, database, user }) => ({ host, port, database, user });
  const cases = [
    ["explicit path", "reader@database.example/app", {}, true],
    ["absent path", "reader@database.example", {}, false],
    ["root path", "reader@database.example/", {}, false],
    ["conflicting users without path", "authority@database.example?user=app", {}, false],
    ["conflicting users with path", "authority@database.example/app?user=app", {}, false],
    ["matching users", "reader@database.example/app?user=reader", {}, true],
    ["query user only", "database.example/app?user=reader", {}, true],
    ["ambient database without path", "reader@database.example", { PGDATABASE: "ambient" }, false],
    ["ambient user fallback", "database.example/app", { PGUSER: "ambient" }, false],
    ["ambient port fallback", "reader@database.example/app", { PGPORT: "6543" }, false],
    ["explicit target overrides environment", "reader@database.example:5432/app", { PGDATABASE: "ambient", PGUSER: "ambient", PGPORT: "6543" }, true],
    ["encoded names", "read%20role@database.example/app%20data%2Fpart?user=read%20role", {}, true],
    ["conflicting ports", "reader@database.example:5432/app?port=6543", {}, false],
    ["repeated users", "reader@database.example/app?user=other&user=reader", {}, false],
  ];
  for (const [name, suffix, env, accepted] of cases) await t.test(name, async () => {
    names.forEach((key) => delete process.env[key]); Object.assign(process.env, env);
    const url = `postgresql://${suffix}`;
    if (accepted) {
      const expected = target(new pg.Client({ connectionString: url }));
      assert.deepEqual(target(effectiveLedgerConfig(url)), expected);
      assert.deepEqual(target(await effectiveDefaultStampConfig(url)), expected);
      if (name === "encoded names") assert.deepEqual(expected, { host: "database.example", port: 5432, database: "app data%2Fpart", user: "read role" });
    } else {
      const refusal = { code: "DATABASE_URL_TARGET_AMBIGUOUS", message: "DATABASE_URL target is ambiguous. Use an explicit database path and consistent URL target fields without environment fallbacks. Refusing to connect." };
      assert.throws(() => pgConfigForDatabaseUrl(url), refusal);
      let loaded = false;
      await assert.rejects(createDefaultStampClient(url, { loadPrismaClient: async () => { loaded = true; throw new Error("unexpected load"); } }), refusal);
      assert.equal(loaded, false);
    }
  });
});
test("stamp reader distinguishes TLS handshake resets through the real Prisma adapter", async (t) => {
  for (const [name, sslmode, secure, code, expected] of [
    ["handshake reset", "require", false, "ECONNRESET", "STAMP_TLS_READ_FAILED"],
    ["post-handshake reset", "require", true, "ECONNRESET", "ECONNRESET"],
    ["non-TLS reset", "disable", false, "ECONNRESET", "ECONNRESET"],
    ["handshake timeout", "require", false, "ETIMEDOUT", "ETIMEDOUT"],
  ]) {
    await t.test(name, async () => {
      const createClient = (url) => createDefaultStampClient(url, {
        loadPrismaClient: async () => {
          const { createPrismaClient } = await import("./lib/prisma-client.mjs");
          return {
            createPrismaClient: (connectionString, config) => createPrismaClient(connectionString, {
              ...config,
              Client: class extends (config.Client ?? pg.Client) {
                constructor(options) {
                  super(options);
                  this.connection.startup = () => {};
                  // Inject at the transport boundary; real pg and Prisma propagate the error.
                  this.connection.connect = () => queueMicrotask(() => {
                    if (this.ssl) this.connection.emit("sslconnect");
                    if (secure) this.connection.stream.emit("secureConnect");
                    this.connection.emit("error", Object.assign(new Error("read failed"), { code }));
                  });
                }
              },
            }),
          };
        },
      });
      await assert.rejects(
        assertProductionDatabaseNotStamped(`postgresql://database.example/app?sslmode=${sslmode}`, createClient),
        (error) => {
          if (expected === "STAMP_TLS_READ_FAILED") {
            assert.equal(error.code, expected);
            assert.equal(error.message, "[disposable-stamp] Refusing build because TLS failed while reading the disposable stamp. Verify the production database URL and certificate settings, then redeploy.");
          } else {
            assert.equal(error.code, expected);
          }
          return true;
        },
      );
    });
  }
});
test("stamp and ledger clients use the effective host and requested TLS policy", async (t) => {
  const cases = [
    ["explicit hostname defaults to TLS", "postgresql://user:password@database.example:5432/app", "database.example", { rejectUnauthorized: false, hostnameValidation: true }], ["require encrypts without certificate validation", "postgresql://user:password@database.example:5432/app?sslmode=require", "database.example", { rejectUnauthorized: false, hostnameValidation: true }],
    ["Neon-style require encrypts without certificate validation", "postgresql://user:password@ep-example.neon.tech/neondb?sslmode=require", "ep-example.neon.tech", { rejectUnauthorized: false, hostnameValidation: true }], ["prefer encrypts without certificate validation", "postgresql://user:password@database.example:5432/app?sslmode=prefer", "database.example", { rejectUnauthorized: false, hostnameValidation: true }],
    ["verify-ca validates certificates", "postgresql://user:password@database.example:5432/app?sslmode=verify-ca", "database.example", { rejectUnauthorized: true, hostnameValidation: false }], ["verify-full validates certificates and hostnames", "postgresql://user:password@database.example:5432/app?sslmode=verify-full", "database.example", { rejectUnauthorized: true, hostnameValidation: true }],
    ["disable stays non-TLS", "postgresql://user:password@database.example:5432/app?sslmode=disable", "database.example", false], ["plain localhost stays non-TLS", "postgresql://user:password@localhost:5432/app", "localhost", false],
    ["plain IPv4 loopback stays non-TLS", "postgresql://user:password@127.0.0.1:5432/app", "127.0.0.1", false], ["plain IPv6 loopback stays non-TLS", "postgresql://user:password@[::1]:5432/app", "::1", false],
    ["matching query host is accepted", "postgresql://user:password@database.example:5432/app?host=database.example&sslmode=require", "database.example", { rejectUnauthorized: false, hostnameValidation: true }], ["matching query hostaddr is accepted", "postgresql://user:password@127.0.0.1:5432/app?hostaddr=127.0.0.1&sslmode=require", "127.0.0.1", false],
    ["sslnegotiation cannot override disabled TLS", "postgresql://user:password@database.example:5432/app?sslmode=disable&sslnegotiation=direct", "database.example", false], ["URL timeouts cannot override stamp limits", "postgresql://user:password@database.example:5432/app?query_timeout=60000&statement_timeout=60000", "database.example", { rejectUnauthorized: false, hostnameValidation: true }],
  ];

  const originalPgHost = process.env.PGHOST;
  const originalPgHostaddr = process.env.PGHOSTADDR;
  delete process.env.PGHOST;
  delete process.env.PGHOSTADDR;
  try {
    for (const [name, databaseUrl, host, ssl] of cases) {
      await t.test(name, async () => {
        if (name === "sslnegotiation cannot override disabled TLS") {
          assert.throws(() => effectiveLedgerConfig(databaseUrl), { code: "DATABASE_URL_TLS_AMBIGUOUS" });
          await assert.rejects(effectiveDefaultStampConfig(databaseUrl), { code: "DATABASE_URL_TLS_AMBIGUOUS" });
          return;
        }
        const ledgerConfig = effectiveLedgerConfig(databaseUrl);
        const stampConfig = await effectiveDefaultStampConfig(databaseUrl);
        assert.deepEqual({ host: ledgerConfig.host, ssl: tlsSummary(ledgerConfig.ssl) }, { host, ssl });
        assert.deepEqual({ host: stampConfig.host, ssl: tlsSummary(stampConfig.ssl) }, { host: ledgerConfig.host, ssl: tlsSummary(ledgerConfig.ssl) });
        assert.equal(stampConfig.poolOptions.connectionTimeoutMillis, 10_000);
        assert.equal(stampConfig.poolOptions.statement_timeout, 10_000);
        assert.equal(stampConfig.poolOptions.query_timeout, 10_000);
        assert.equal(Number(stampConfig.queryTimeout), 10_000);
        assert.equal(Number(stampConfig.statementTimeout), 10_000);
      });
    }
  } finally {
    if (originalPgHost === undefined) delete process.env.PGHOST;
    else process.env.PGHOST = originalPgHost;
    if (originalPgHostaddr === undefined) delete process.env.PGHOSTADDR;
    else process.env.PGHOSTADDR = originalPgHostaddr;
  }
});
test("verified real pg clients load a private sslrootcert CA", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "conference-os-ca-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const caPath = path.join(directory, "private-ca.pem");
  const ca = "-----BEGIN CERTIFICATE-----\nprivate test CA\n-----END CERTIFICATE-----\n";
  await writeFile(caPath, ca);
  for (const sslmode of ["verify-ca", "verify-full"]) {
    await t.test(sslmode, () => {
      const databaseUrl = new URL("postgresql://user:password@database.example:5432/app");
      databaseUrl.searchParams.set("sslmode", sslmode);
      databaseUrl.searchParams.set("sslrootcert", caPath);
      const client = new pg.Client(pgConfigForDatabaseUrl(databaseUrl.toString()));
      assert.equal(client.ssl.ca, ca);
    });
  }
});
test("sslrootcert fails closed when it cannot be used safely", async (t) => {
  const unreadablePath = await mkdtemp(path.join(tmpdir(), "conference-os-unreadable-ca-"));
  t.after(() => rm(unreadablePath, { recursive: true, force: true }));
  const cases = [
    ["missing verify-ca file", "verify-ca", "/missing/private-ca.pem"], ["missing verify-full file", "verify-full", "/missing/private-ca.pem"],
    ["unreadable verify-full path", "verify-full", unreadablePath], ["require mode", "require", "/private/ca.pem"],
    ["prefer mode", "prefer", "/private/ca.pem"], ["disable mode", "disable", "/private/ca.pem"],
  ];
  for (const [name, sslmode, sslrootcert] of cases) {
    await t.test(name, () => {
      const databaseUrl = new URL("postgresql://user:password@database.example:5432/app");
      databaseUrl.searchParams.set("sslmode", sslmode);
      databaseUrl.searchParams.set("sslrootcert", sslrootcert);
      assert.throws(
        () => pgConfigForDatabaseUrl(databaseUrl.toString()),
        (error) => {
          assert.equal(error.code, "DATABASE_URL_TLS_AMBIGUOUS");
          assert.equal(
            error.message,
            "DATABASE_URL TLS policy is ambiguous because of the sslrootcert parameter. Refusing to connect.",
          );
          assert.doesNotMatch(error.message, /missing|private|password|database\.example/i);
          return true;
        },
      );
    });
  }
});
test("sslrootcert=system keeps the default trust store for verified real pg clients", () => {
  for (const sslmode of ["verify-ca", "verify-full"]) {
    const databaseUrl = new URL("postgresql://user:password@database.example:5432/app");
    databaseUrl.searchParams.set("sslmode", sslmode);
    databaseUrl.searchParams.set("sslrootcert", "system");
    const client = new pg.Client(pgConfigForDatabaseUrl(databaseUrl.toString()));
    assert.equal(client.ssl.ca, undefined);
  }
});

test("ambiguous database URL TLS inputs fail closed without exposing credentials", async (t) => {
  const cases = [
    ["socket query host", "postgresql://user:password@/app?host=database.example", "host"], ["socket PGHOST", "postgresql://user:password@/app", "PGHOST", { PGHOST: "database.example" }],
    ["socket verified query host", "postgresql://user:password@/app?host=database.example&sslmode=verify-full", "host"], ["socket query hostaddr", "postgresql://user:password@/app?hostaddr=192.0.2.1", "hostaddr"],
    ["socket PGHOSTADDR", "postgresql://user:password@/app", "PGHOSTADDR", { PGHOSTADDR: "192.0.2.1" }], ["different query host", "postgresql://user:password@localhost/app?host=database.example&sslmode=require", "host"],
    ["different query hostaddr", "postgresql://user:password@database.example/app?hostaddr=192.0.2.1&sslmode=require", "hostaddr"], ["percent-encoded localhost authority", "postgresql://user:password@%6c%6f%63%61%6c%68%6f%73%74/app", "hostname"],
    ["percent-encoded IPv4 authority", "postgresql://user:password@%31%32%37%2e%30%2e%30%2e%31/app", "hostname"], ["percent-encoded IPv6 authority", "postgresql://user:password@%3a%3a1/app", "hostname"],
    ["percent-encoded socket authority", "postgresql://user:password@%2Fvar%2Frun%2Fpostgresql/app", "hostname"], ["bracketed localhost query host", "postgresql://user:password@localhost/app?host=[localhost]", "host"],
    ["bracketed IPv6 query host", "postgresql://user:password@[::1]/app?host=[::1]", "host"], ["ssl after verified sslmode", "postgresql://user:password@database.example/app?sslmode=verify-full&ssl=0", "ssl"],
    ["ssl before verified sslmode", "postgresql://user:password@database.example/app?ssl=0&sslmode=verify-full", "ssl"], ["ssl false", "postgresql://user:password@database.example/app?ssl=false", "ssl"],
    ["sslcert", "postgresql://user:password@database.example/app?sslcert=client.crt", "sslcert"], ["sslkey", "postgresql://user:password@database.example/app?sslkey=client.key", "sslkey"],
    ["sslpassword", "postgresql://user:password@database.example/app?sslpassword=secret", "sslpassword"], ["repeated sslmode", "postgresql://user:password@database.example/app?sslmode=require&sslmode=verify-full", "sslmode"],
    ["repeated identical sslmode", "postgresql://user:password@database.example/app?sslmode=require&sslmode=require", "sslmode"], ["unknown sslmode", "postgresql://user:password@database.example/app?sslmode=allow", "sslmode"],
    ["unsupported sslnegotiation", "postgresql://user:password@database.example/app?sslnegotiation=prefer", "sslnegotiation"], ["wrong-case sslnegotiation", "postgresql://user:password@database.example/app?sslnegotiation=DIRECT", "sslnegotiation"],
    ["empty sslnegotiation", "postgresql://user:password@database.example/app?sslnegotiation=", "sslnegotiation"], ["repeated sslnegotiation", "postgresql://user:password@database.example/app?sslnegotiation=direct&sslnegotiation=postgres", "sslnegotiation"],
  ];
  for (const [name, databaseUrl, parameter, environment = {}] of cases) {
    await t.test(name, () => {
      const originalPgHost = process.env.PGHOST;
      const originalPgHostaddr = process.env.PGHOSTADDR;
      delete process.env.PGHOST;
      delete process.env.PGHOSTADDR;
      Object.assign(process.env, environment);
      try {
        assert.throws(
          () => pgConfigForDatabaseUrl(databaseUrl),
          (error) => {
            assert.equal(error.code, "DATABASE_URL_TLS_AMBIGUOUS");
            assert.match(error.message, new RegExp(`\\b${parameter}\\b`, "i"));
            assert.doesNotMatch(error.message, /user:password|database\.example|192\.0\.2\.1|=secret/);
            return true;
          },
        );
      } finally {
        if (originalPgHost === undefined) delete process.env.PGHOST;
        else process.env.PGHOST = originalPgHost;
        if (originalPgHostaddr === undefined) delete process.env.PGHOSTADDR;
        else process.env.PGHOSTADDR = originalPgHostaddr;
      }
    });
  }
});

test("default stamp client reports dependency loading failures without leaking details", async () => {
  await assert.rejects(
    createDefaultStampClient("postgresql://user:secret@localhost:5432/app", {
      loadPrismaClient: async () => {
        throw new Error("cannot find tsx at /sensitive/path");
      },
    }),
    (error) => {
      assert.match(error.message, /disposable-stamp client could not be loaded/i);
      assert.doesNotMatch(error.message, /sensitive|secret|tsx/i);
      return true;
    },
  );
});
