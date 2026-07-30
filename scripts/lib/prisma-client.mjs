/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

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
 * @returns {PrismaClient}
 */
export function createPrismaClient(url = process.env.DATABASE_URL) {
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Prisma 7 needs a connection string to build a driver adapter."
    );
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}
