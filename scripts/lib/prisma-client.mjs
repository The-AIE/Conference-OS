/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { require as loadTypeScript } from "tsx/cjs/api";
import { PrismaPg } from "@prisma/adapter-pg";

// Bare `node` cannot load the prisma-client TypeScript output, and the
// `@prisma/client` npm stub is CJS (`module.exports = { ...require(...) }`)
// so ESM named imports fail (`Named export 'PrismaClient' not found`).
const { PrismaClient } = loadTypeScript(
  "../../src/generated/prisma/client.ts",
  import.meta.url
);

/**
 * Build a PrismaClient for plain-Node (.mjs) scripts.
 *
 * Mirror of src/lib/prisma-factory.ts, which the TypeScript scripts and tests
 * use. Two copies rather than one because these .mjs files run under bare
 * `node` with no TypeScript loader, so they cannot import the .ts version.
 *
 * Prisma 7 requires a driver adapter — without one a client has no idea where
 * the database is, since the datasource block no longer carries a url.
 *
 * @param {string | undefined} url Connection string; defaults to DATABASE_URL.
 * @param {Omit<import("pg").PoolConfig, "connectionString">} [connectionOptions] Driver limits for bounded script preflights.
 * @returns {PrismaClient}
 */
export function createPrismaClient(url = process.env.DATABASE_URL, connectionOptions = {}) {
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Prisma 7 needs a connection string to build a driver adapter."
    );
  }
  return new PrismaClient({ adapter: new PrismaPg({ ...connectionOptions, connectionString: url }) });
}
