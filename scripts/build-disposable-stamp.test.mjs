/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultStampClient } from "./build-disposable-stamp.mjs";

test("default stamp client matches build-time database TLS and timeout settings", async () => {
  const calls = [];
  const client = {};
  const databaseUrl = "postgresql://user:password@database.example:5432/app?sslmode=require";

  const result = await createDefaultStampClient(databaseUrl, {
    loadPrismaClient: async () => ({
      createPrismaClient(url, options) {
        calls.push({ url, options });
        return client;
      },
    }),
  });

  assert.equal(result, client);
  assert.deepEqual(calls, [{
    url: databaseUrl,
    options: {
      connectionTimeoutMillis: 10_000,
      statement_timeout: 10_000,
      query_timeout: 10_000,
      ssl: { rejectUnauthorized: false },
    },
  }]);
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
