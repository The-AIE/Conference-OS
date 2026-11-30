/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import pg from "pg";

import {
  isDatabaseUrlTargetAmbiguous,
  isDatabaseUrlTlsAmbiguous,
  pgConfigForDatabaseUrl,
} from "./migration-ledger-renames.mjs";

const stampClientLoadFailureCode = "STAMP_CLIENT_LOAD_FAILED";
const stampTlsReadFailureCode = "STAMP_TLS_READ_FAILED";
const stampedDatabaseRefusalCode = "STAMPED_DATABASE_REFUSAL";

export async function createDefaultStampClient(databaseUrl, options = {}) {
  try {
    const stampDatabaseUrl = new URL(databaseUrl);
    stampDatabaseUrl.searchParams.delete("query_timeout");
    stampDatabaseUrl.searchParams.delete("statement_timeout");
    const { connectionString, ...connectionOptions } = pgConfigForDatabaseUrl(stampDatabaseUrl.toString(), {
      connectionTimeoutMillis: 10_000,
      statement_timeout: 10_000,
      query_timeout: 10_000,
    });
    const loadPrismaClient = options.loadPrismaClient
      ?? (() => import("./lib/prisma-client.mjs"));
    const { createPrismaClient } = await loadPrismaClient();
    // One stamp attempt owns this client; any handshake reset invalidates that attempt.
    let tlsHandshakeReset = false;
    // Prisma can reduce ECONNRESET to ConnectionClosed, losing the TLS phase.
    // Observe each pool connection before the adapter maps its transport error.
    class StampClient extends pg.Client {
      constructor(config) {
        super(config);
        let secure = false;
        this.connection.once("sslconnect", () => {
          this.connection.stream.once("secureConnect", () => { secure = true; });
        });
        this.connection.prependListener("error", (error) => {
          if (this.ssl && !secure && error.code === "ECONNRESET") tlsHandshakeReset = true;
        });
      }
    }
    const client = createPrismaClient(connectionString, { ...connectionOptions, Client: StampClient });
    client.$stampTlsHandshakeFailed = () => tlsHandshakeReset;
    return client;
  } catch (cause) {
    if (isDatabaseUrlTlsAmbiguous(cause) || isDatabaseUrlTargetAmbiguous(cause)) throw cause;
    const error = new Error(
      "[disposable-stamp] Refusing build because the disposable-stamp client could not be loaded. " +
      "Verify Vercel installed project dependencies and npm postinstall generated the Prisma client before the build command.",
    );
    error.code = stampClientLoadFailureCode;
    throw error;
  }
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

function isTlsHandshakeError(error) {
  const candidates = [
    error,
    error?.cause,
    error?.meta?.driverAdapterError?.cause,
  ];
  return candidates.some((candidate) => {
    const code = String(candidate?.code ?? candidate?.originalCode ?? "");
    const kind = String(candidate?.kind ?? "");
    const message = String(candidate?.message ?? candidate?.originalMessage ?? "");
    return code === "P1011"
      || /^(?:ERR_(?:TLS|SSL)_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_(?:GET_ISSUER_CERT(?:_LOCALLY)?|VERIFY_LEAF_SIGNATURE))/.test(code)
      || ["TlsError", "TlsConnectionError"].includes(kind)
      || /^(?:self[- ]signed certificate|certificate (?:has expired|is not yet valid)|(?:TLS|SSL) (?:handshake|connection|error)|(?:Client network socket )?disconnected before secure TLS connection was established|The server does not support SSL connections|There was an error establishing an SSL connection)(?:\b|$)/i.test(message);
  });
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
  createClient = createDefaultStampClient,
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
    const adapterCause = error?.meta?.driverAdapterError?.cause;
    const code = adapterCause?.originalCode
      ?? error?.meta?.code ?? error?.code;
    if (
      code === "42P01"
      || code === "P2021"
      || adapterCause?.kind === "TableDoesNotExist"
    ) {
      return;
    }
    if (client?.$stampTlsHandshakeFailed?.() || isTlsHandshakeError(error) || isDatabaseUrlTlsAmbiguous(error)) {
      const tlsError = new Error(
        "[disposable-stamp] Refusing build because TLS failed while reading the disposable stamp. " +
        "Verify the production database URL and certificate settings, then redeploy.",
      );
      tlsError.code = stampTlsReadFailureCode;
      throw tlsError;
    }
    throw error;
  } finally {
    readFinished = true;
    if (client) await disposeClient(client);
  }

  if (stamp !== null) {
    const error = new Error(
      "[disposable-stamp] Refusing build: the production database is stamped disposable. " +
      "After owner approval that this is the intended production database, remove its stamp with " +
      "DATABASE_URL=<target-database-url> npm run db:stamp-disposable -- --remove, then redeploy. " +
      "If the target is still disposable, repoint Production to an unstamped database instead.",
    );
    error.code = stampedDatabaseRefusalCode;
    throw error;
  }
  console.log("[disposable-stamp] Production database has no disposable stamp.");
}

export function isStampClientLoadFailure(error) {
  return error?.code === stampClientLoadFailureCode;
}

export function isStampTlsReadFailure(error) {
  return error?.code === stampTlsReadFailureCode;
}

export function isStampedDatabaseRefusal(error) {
  return error?.code === stampedDatabaseRefusalCode;
}
