/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

async function createStampClient(databaseUrl) {
  const { createPrismaClient } = await import("./lib/prisma-client.mjs");
  return createPrismaClient(databaseUrl, {
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
    query_timeout: 10_000,
  });
}

// The driver limits cover sockets and SQL; this deadline also covers client
// initialization and adapters that fail to settle their promises.
async function withTimeout(operation, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Disposable-stamp deadline exceeded")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function disposeClient(client) {
  try {
    // Prisma may wait for an outstanding query during disconnect. Always try
    // disposal, but do not let cleanup defeat the read deadline or a refusal.
    await withTimeout(client.$disconnect(), 1_000);
  } catch {
    console.warn("[disposable-stamp] Warning: database-client cleanup failure.");
  }
}

/**
 * Unlike the destructive-script reader, deployment must distinguish a missing
 * table from other read errors and refuse even a stamp copied from another URL.
 * @param {string} databaseUrl
 * @param {(url: string) => Promise<{
 *   disposableDatabaseStamp: { findFirst: (args: { select: { id: true } }) => Promise<{ id: string } | null> },
 *   $connect: () => Promise<void>,
 *   $disconnect: () => Promise<void>,
 * }> | {
 *   disposableDatabaseStamp: { findFirst: (args: { select: { id: true } }) => Promise<{ id: string } | null> },
 *   $connect: () => Promise<void>,
 *   $disconnect: () => Promise<void>,
 * }} [createClient]
 */
export async function assertProductionDatabaseNotStamped(
  databaseUrl,
  createClient = createStampClient,
) {
  let client;
  let stamp;
  let readFinished = false;
  try {
    stamp = await withTimeout((async () => {
      const created = await createClient(databaseUrl);
      if (readFinished) {
        // A factory resolving after the deadline still owns a client to dispose.
        await disposeClient(created);
        return null;
      }
      client = created;
      await client.$connect();
      if (readFinished) return null;
      // Use the model's mapped schema even if the URL overrides search_path.
      return await client.disposableDatabaseStamp.findFirst({ select: { id: true } });
    })(), 15_000);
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
    readFinished = true;
    if (client) await disposeClient(client);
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
