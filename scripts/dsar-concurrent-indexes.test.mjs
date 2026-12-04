/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('DSAR indexes each run as one concurrent statement outside an implicit transaction', () => {
  const root = new URL('../prisma/migrations/', import.meta.url);
  let indexes = 0;
  for (const name of readdirSync(root).filter((name) => name.includes('_dsar_'))) {
    const sql = readFileSync(new URL(`${name}/migration.sql`, root), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
    const statements = sql.split(';').map((part) => part.trim()).filter(Boolean);
    for (const statement of statements) {
      if (!/^CREATE (UNIQUE )?INDEX/i.test(statement)) continue;
      indexes++;
      assert.match(statement, /^CREATE (UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS /, name);
      assert.equal(statements.length, 1, `${name}: Prisma sends multi-statement SQL in an implicit transaction`);
    }
  }
  assert.ok(indexes > 60, 'all DSAR index families are covered');
});
