/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { createDefaultStampClient } from "./build-disposable-stamp.mjs";
import { pgConfigForDatabaseUrl } from "./migration-ledger-renames.mjs";

async function effectiveDefaultStampConfig(databaseUrl) {
  const prisma = await createDefaultStampClient(databaseUrl);
  const adapter = await prisma._engineConfig.adapter.connect();
  try {
    const pool = adapter.underlyingDriver();
    const client = new pool.Client(pool.options);
    return {
      poolOptions: pool.options,
      host: client.host,
      ssl: client.ssl,
    };
  } finally {
    await adapter.dispose();
    await prisma.$disconnect();
  }
}

function effectiveLedgerConfig(databaseUrl) {
  const client = new pg.Client(pgConfigForDatabaseUrl(databaseUrl, {
    connectionTimeoutMillis: 10_000,
  }));
  return { host: client.host, ssl: client.ssl };
}

function tlsSummary(ssl) {
  if (ssl === false) return false;
  return {
    rejectUnauthorized: ssl.rejectUnauthorized,
    hostnameValidation: ssl.checkServerIdentity === undefined,
  };
}

test("stamp and ledger clients use the effective host and requested TLS policy", async (t) => {
  const cases = [
    ["require encrypts without certificate validation", "postgresql://user:password@database.example:5432/app?sslmode=require", "database.example", { rejectUnauthorized: false, hostnameValidation: true }],
    ["prefer encrypts without certificate validation", "postgresql://user:password@database.example:5432/app?sslmode=prefer", "database.example", { rejectUnauthorized: false, hostnameValidation: true }],
    ["verify-ca validates certificates", "postgresql://user:password@database.example:5432/app?sslmode=verify-ca", "database.example", { rejectUnauthorized: true, hostnameValidation: false }],
    ["verify-full validates certificates and hostnames", "postgresql://user:password@database.example:5432/app?sslmode=verify-full", "database.example", { rejectUnauthorized: true, hostnameValidation: true }],
    ["disable stays non-TLS", "postgresql://user:password@database.example:5432/app?sslmode=disable", "database.example", false],
    ["localhost stays non-TLS", "postgresql://user:password@localhost:5432/app?sslmode=require", "localhost", false],
    ["IPv4 loopback stays non-TLS", "postgresql://user:password@127.0.0.1:5432/app?sslmode=require", "127.0.0.1", false],
    ["IPv6 loopback stays non-TLS", "postgresql://user:password@[::1]:5432/app?sslmode=require", "::1", false],
    ["remote query host override keeps TLS", "postgresql://user:password@localhost:5432/app?host=database.example&sslmode=require", "database.example", { rejectUnauthorized: false, hostnameValidation: true }],
  ];

  for (const [name, databaseUrl, host, ssl] of cases) {
    await t.test(name, async () => {
      const ledgerConfig = effectiveLedgerConfig(databaseUrl);
      const stampConfig = await effectiveDefaultStampConfig(databaseUrl);
      assert.deepEqual({ host: ledgerConfig.host, ssl: tlsSummary(ledgerConfig.ssl) }, { host, ssl });
      assert.deepEqual(
        { host: stampConfig.host, ssl: tlsSummary(stampConfig.ssl) },
        { host: ledgerConfig.host, ssl: tlsSummary(ledgerConfig.ssl) },
      );
      assert.equal(stampConfig.poolOptions.connectionTimeoutMillis, 10_000);
      assert.equal(stampConfig.poolOptions.statement_timeout, 10_000);
      assert.equal(stampConfig.poolOptions.query_timeout, 10_000);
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
