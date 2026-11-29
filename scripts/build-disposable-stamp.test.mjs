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
    return {
      poolOptions: pool.options,
      ssl: new pool.Client(pool.options).ssl,
    };
  } finally {
    await adapter.dispose();
    await prisma.$disconnect();
  }
}

test("default stamp client matches effective build-time database TLS and timeout settings", async () => {
  const remoteUrl = "postgresql://user:password@database.example:5432/app?sslmode=require";
  const ledgerClient = new pg.Client(pgConfigForDatabaseUrl(remoteUrl, {
    connectionTimeoutMillis: 10_000,
  }));

  const stampConfig = await effectiveDefaultStampConfig(remoteUrl);
  assert.equal(stampConfig.poolOptions.connectionTimeoutMillis, 10_000);
  assert.equal(stampConfig.poolOptions.statement_timeout, 10_000);
  assert.equal(stampConfig.poolOptions.query_timeout, 10_000);
  assert.deepEqual(stampConfig.ssl, ledgerClient.ssl);
  assert.deepEqual(stampConfig.ssl, { rejectUnauthorized: false });

  const localUrl = "postgresql://user:password@localhost:5432/app?sslmode=require";
  assert.equal((await effectiveDefaultStampConfig(localUrl)).ssl, false);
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
