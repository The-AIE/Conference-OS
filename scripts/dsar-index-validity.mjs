/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { sslForDatabaseUrl } from './migration-ledger-renames.mjs';
import { redactDatabaseCredentials } from './schema-diff-guard.mjs';

/** Read names from the staged migration prefix, including non-expression indexes. */
export function dsarIndexNames(migrationsDir) {
  const names = new Set();
  for (const entry of fs.readdirSync(migrationsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.includes('_dsar_')) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, entry.name, 'migration.sql'), 'utf8');
    for (const match of sql.matchAll(/^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?"([^"]+)"/gm)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

/** Prisma's schema diff does not expose pg_index.indisvalid for expression indexes. */
export async function verifyDsarIndexes(databaseUrl, migrationsDir, options = {}) {
  const names = dsarIndexNames(migrationsDir);
  if (names.length === 0) return; // Older pinned prefixes may predate DSAR.
  const schema = new URL(databaseUrl).searchParams.get('schema') || 'public';
  const Client = options.Client ?? pg.Client;
  const client = new Client({
    connectionString: databaseUrl,
    ssl: sslForDatabaseUrl(databaseUrl),
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
  });
  try {
    await client.connect();
    const { rows } = await client.query(`
      SELECT c.relname AS name, i.indisvalid AS valid
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = ANY($1::text[]) AND n.nspname = $2
      ORDER BY c.relname
    `, [names, schema]);
    const present = new Set(rows.map((row) => row.name));
    const missing = names.filter((name) => !present.has(name));
    if (missing.length) {
      throw new Error(`Missing DSAR indexes: ${missing.join(', ')}. Restore the missing indexes before retrying migrations.`);
    }
    const invalid = rows.filter((row) => !row.valid);
    if (invalid.length) {
      throw new Error(`Invalid DSAR indexes: ${invalid.map((row) => row.name).join(', ')}. Repair the failed concurrent index builds before retrying migrations.`);
    }
  } catch (error) {
    throw new Error(`DSAR index verification failed: ${redactDatabaseCredentials(error instanceof Error ? error.message : String(error), databaseUrl)}`);
  } finally {
    try { await client.end(); } catch { /* Preserve the catalog/connect failure. */ }
  }
}
