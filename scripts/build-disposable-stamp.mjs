/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

async function createStampClient(databaseUrl) {
  const { createPrismaClient } = await import("./lib/prisma-client.mjs");
  return createPrismaClient(databaseUrl);
}

/**
 * Unlike the destructive-script reader, deployment must distinguish a missing
 * table from other read errors and refuse even a stamp copied from another URL.
 * @param {string} databaseUrl
 * @param {(url: string) => Promise<{
 *   disposableDatabaseStamp: { findFirst: (args: { select: { id: true } }) => Promise<{ id: string } | null> },
 *   $disconnect: () => Promise<void>,
 * }> | {
 *   disposableDatabaseStamp: { findFirst: (args: { select: { id: true } }) => Promise<{ id: string } | null> },
 *   $disconnect: () => Promise<void>,
 * }} [createClient]
 */
export async function assertProductionDatabaseNotStamped(
  databaseUrl,
  createClient = createStampClient,
) {
  let client;
  let stamp;
  try {
    client = await createClient(databaseUrl);
    // Use the model's mapped schema even if the URL overrides search_path.
    stamp = await client.disposableDatabaseStamp.findFirst({ select: { id: true } });
  } catch (error) {
    // Prisma errors wrap the PostgreSQL SQLSTATE in metadata.
    const code = error?.meta?.driverAdapterError?.cause?.originalCode
      ?? error?.meta?.code ?? error?.code;
    if (code !== "42P01") {
      // Never log the raw client error: it can contain connection credentials.
      console.warn(
        "[disposable-stamp] Warning: database-read failure; disposable stamp could not be read. Continuing with the schema-diff check.",
      );
    }
    return;
  } finally {
    if (client) {
      try {
        await client.$disconnect();
      } catch {
        // Cleanup must not turn a confirmed stamp into an allowed deployment.
        console.warn("[disposable-stamp] Warning: database-client cleanup failure.");
      }
    }
  }

  if (stamp !== null) {
    throw new Error(
      "[disposable-stamp] Refusing build: the production database is stamped disposable. " +
      "After owner approval that this is the intended production database, remove its stamp with " +
      "DATABASE_URL=<target-database-url> npm run db:stamp-disposable -- --remove, then redeploy. " +
      "If the target is still disposable, repoint Production to an unstamped database instead.",
    );
  }
  console.log("[disposable-stamp] Production database has no disposable stamp.");
}
