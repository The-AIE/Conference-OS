/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/is-main.mjs';
import pg from 'pg';
import { pgConfigForDatabaseUrl } from './lib/maintenance-database-policy.mjs';

/** Read DSAR and the reviewed invoice index definitions from the staged prefix. */
export function dsarIndexDefinitions(migrationsDir) {
  const definitions = new Map();
  for (const entry of fs.readdirSync(migrationsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || (!entry.name.includes('_dsar_') && entry.name !== '20261216221500_invoice_capture_order_index')) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, entry.name, 'migration.sql'), 'utf8');
    for (const match of sql.matchAll(/^CREATE (?:UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?"([^"]+)"[^;]*;?/gm)) {
      definitions.set(match[1], match[0]);
    }
  }
  return definitions;
}

export function dsarIndexNames(migrationsDir) {
  return [...dsarIndexDefinitions(migrationsDir).keys()].sort();
}

/**
 * Parse the expression grammar used by the enrolled indexes. Preserve
 * literal bytes, identifier case, operator grouping and collation placement;
 * accept PostgreSQL's redundant parentheses, literal text casts and IN/ANY
 * spelling. Unsupported syntax fails closed rather than being stripped away.
 */
function normalizeDefinition(sql, schema) {
  const tokens = [];
  const keywords = new Set(['create', 'unique', 'index', 'concurrently', 'if', 'not', 'exists', 'on', 'using', 'where', 'array', 'any', 'in', 'collate', 'coalesce']);
  const lexer = /\s+|"(?:""|[^"])*"|'(?:''|[^'])*'|[a-zA-Z_][a-zA-Z_0-9$]*|::|#>|\|\||[().,;=\[\]]/gy;
  let offset = 0;
  while (offset < sql.length) {
    lexer.lastIndex = offset;
    const match = lexer.exec(sql);
    if (!match) throw new Error('Unsupported index syntax');
    offset = lexer.lastIndex;
    const token = match[0];
    if (/^\s+$/.test(token)) continue;
    tokens.push(token.startsWith('"')
      ? (/^"[a-z_][a-z_0-9$]*"$/.test(token) && !keywords.has(token.slice(1, -1)) ? token.slice(1, -1) : token)
      : token.startsWith("'") ? token : token.toLowerCase());
  }
  let cursor = 0;
  const take = () => tokens[cursor++];
  const accept = token => tokens[cursor] === token && (++cursor, true);
  const expect = token => { if (!accept(token)) throw new Error('Unsupported index syntax'); };
  const identifier = () => {
    const token = take();
    if (!token || !/^(?:[a-z_][a-z_0-9$]*|"(?:""|[^"])+")$/.test(token)) throw new Error('Expected identifier');
    return token;
  };
  const list = end => {
    const values = [];
    if (accept(end)) return values;
    do { values.push(expression()); } while (accept(','));
    expect(end);
    return values;
  };
  const expression = (minimum = 0, preserveLiteralCast = false) => {
    let left;
    if (accept('(')) { left = expression(0, preserveLiteralCast); expect(')'); }
    else if (accept('array')) { expect('['); left = ['array', list(']')]; }
    else if (tokens[cursor]?.startsWith("'")) left = take();
    else {
      const name = identifier();
      left = accept('(') ? ['call', name, list(')')] : name;
    }
    while (cursor < tokens.length) {
      const operator = tokens[cursor];
      const precedence = { '::': 40, collate: 30, '#>': 20, '||': 20, in: 10, '=': 10 }[operator];
      if (precedence === undefined || precedence < minimum) break;
      take();
      if (operator === '::') {
        let type = identifier();
        if (accept('[')) { expect(']'); type += '[]'; }
        // PostgreSQL resolves untyped string constants to text in these indexes.
        left = !preserveLiteralCast && type === 'text' && typeof left === 'string' && left.startsWith("'") ? left : ['cast', left, type];
      } else if (operator === 'collate') left = ['collate', left, identifier()];
      else if (operator === 'in') { expect('('); left = ['in', left, list(')')]; }
      else {
        let right = expression(precedence + 1, operator === '#>');
        // #> resolves an untyped path literal to text[]; preserve the exact
        // literal bytes and all explicit non-text[] casts in the comparison.
        if (operator === '#>' && typeof right === 'string' && right.startsWith("'")) {
          right = ['cast', right, 'text[]'];
        }
        left = operator === '=' && right[0] === 'call' && right[1] === 'any' && right[2].length === 1 && right[2][0][0] === 'array'
          ? ['in', left, right[2][0][1]] : [operator, left, right];
      }
    }
    return left;
  };
  expect('create');
  const unique = Boolean(accept('unique'));
  expect('index');
  accept('concurrently');
  if (accept('if')) { expect('not'); expect('exists'); }
  const name = identifier();
  expect('on');
  let table = identifier();
  let namespace = schema;
  if (accept('.')) {
    namespace = table.startsWith('"') ? table.slice(1, -1).replaceAll('""', '"') : table;
    table = identifier();
  }
  const method = accept('using') ? identifier() : 'btree';
  expect('(');
  const keys = list(')');
  const predicate = accept('where') ? expression() : null;
  accept(';');
  if (cursor !== tokens.length) throw new Error('Unsupported index syntax');
  return JSON.stringify({ unique, name, namespace, table, method, keys, predicate });
}

/** Prisma's schema diff does not expose validity/readiness for expression indexes. */
export async function verifyDsarIndexes(databaseUrl, migrationsDir, options = {}) {
  const definitions = dsarIndexDefinitions(migrationsDir);
  const names = [...definitions.keys()].sort();
  if (names.length === 0) return; // Older pinned prefixes may predate DSAR.
  const schema = new URL(databaseUrl).searchParams.get('schema') || 'public';
  const Client = options.Client ?? pg.Client;
  const client = new Client(pgConfigForDatabaseUrl(databaseUrl, {
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
  }));
  let failure;
  try {
    await client.connect();
    const { rows } = await client.query(`
      SELECT c.relname AS name, i.indisvalid AS valid, i.indisready AS ready, pg_get_indexdef(i.indexrelid) AS definition
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relname = ANY($1::text[]) AND n.nspname = $2
      ORDER BY c.relname
    `, [names, schema]);
    const present = new Set(rows.map((row) => row.name));
    const missing = names.filter((name) => !present.has(name));
    if (missing.length) {
      failure = `Missing DSAR indexes: ${missing.join(', ')}`;
      throw new Error(failure);
    }
    const invalid = rows.filter((row) => row.valid !== true || row.ready !== true);
    if (invalid.length) {
      failure = `Invalid DSAR indexes: ${invalid.map((row) => row.name).join(', ')}`;
      throw new Error(failure);
    }
    const mismatched = names.filter(name => {
      try {
        return normalizeDefinition(definitions.get(name), schema) !==
          normalizeDefinition(rows.find(row => row.name === name)?.definition, schema);
      } catch { return true; } // Unknown syntax or absent catalog definition fails closed.
    });
    if (mismatched.length) {
      failure = `DSAR index definition mismatch: ${mismatched.join(', ')}`;
      throw new Error(failure);
    }
  } catch {
    // Catalog errors can contain SQL literals or row values, not just credentials.
    throw new Error(`DSAR index verification failed: ${failure ?? 'catalog unavailable'}`);
  } finally {
    try { await client.end(); } catch { /* Preserve the catalog/connect failure. */ }
  }
}

if (isMainModule(import.meta.url)) {
  verifyDsarIndexes(process.env.DATABASE_URL, fileURLToPath(new URL('../prisma/migrations/', import.meta.url)))
    .then(() => console.log('DSAR indexes verified'))
    .catch(error => {
      console.error(error instanceof Error && error.message.startsWith('DSAR index verification failed:')
        ? error.message : 'DSAR index verification failed: configuration unavailable');
      process.exitCode = 1;
    });
}
