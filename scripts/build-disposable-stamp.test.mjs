/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { createDefaultStampClient } from "./build-disposable-stamp.mjs";
import { sslForDatabaseUrl } from "./migration-ledger-renames.mjs";

async function effectiveDefaultStampTls(databaseUrl) {
  const prisma = await createDefaultStampClient(databaseUrl);
  const adapter = await prisma._engineConfig.adapter.connect();
  try {
    const pool = adapter.underlyingDriver();
    return new pool.Client(pool.options).ssl;
  } finally {
    await adapter.dispose();
    await prisma.$disconnect();
  }
}

test("default stamp client matches effective build-time database TLS", async () => {
  const remoteUrl = "postgresql://user:password@database.example:5432/app?sslmode=require";
  const ledgerClient = new pg.Client({
    connectionString: remoteUrl,
    connectionTimeoutMillis: 10_000,
    ssl: sslForDatabaseUrl(remoteUrl),
  });

  const stampTls = await effectiveDefaultStampTls(remoteUrl);
  assert.deepEqual(stampTls, ledgerClient.ssl);
  assert.deepEqual(stampTls, { rejectUnauthorized: false });

  const localUrl = "postgresql://user:password@localhost:5432/app";
  assert.equal(await effectiveDefaultStampTls(localUrl), false);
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
