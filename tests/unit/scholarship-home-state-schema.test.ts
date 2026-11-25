/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ScholarshipApplication.homeState shipped in two steps. #66 (expand) added
 * the column with @ignore, and production-migrate applied it on 2026-11-05.
 * This contract step exposes it to the client for the apply form and the
 * organizer filter. It stays optional: rows from before the field existed
 * have no location, and the column must never become NOT NULL without a
 * backfill and its own expand/contract plan.
 */
describe('ScholarshipApplication.homeState schema', () => {
  const root = process.cwd();
  const schema = readFileSync(join(root, 'prisma/schema.prisma'), 'utf8');
  const model = schema.slice(
    schema.indexOf('model ScholarshipApplication {'),
    schema.indexOf('}', schema.indexOf('model ScholarshipApplication {'))
  );

  it('declares homeState as an optional column the client can use', () => {
    const line = model
      .split('\n')
      .find((l) => /^\s*homeState\s/.test(l));
    expect(line).toBeDefined();
    expect(line).toMatch(/String\?/);
    expect(line).not.toMatch(/@ignore/);
  });

  it('ships exactly one additive migration for the column', () => {
    const dirs = readdirSync(join(root, 'prisma/migrations')).filter((d) =>
      d.endsWith('_scholarship_home_state')
    );
    expect(dirs).toEqual(['20261104201500_scholarship_home_state']);
    const sql = readFileSync(
      join(root, 'prisma/migrations', dirs[0], 'migration.sql'),
      'utf8'
    );
    expect(sql).toMatch(
      /ALTER TABLE "ScholarshipApplication" ADD COLUMN\s+"homeState" TEXT;/
    );
    expect(sql).not.toMatch(/DROP|NOT NULL|ALTER COLUMN/i);
  });

  it('exposes the column with a no-DDL contract migration', () => {
    const sql = readFileSync(
      join(
        root,
        'prisma/migrations/20261105012000_scholarship_home_state_expose/migration.sql'
      ),
      'utf8'
    );
    // Comment-only: every non-blank line is an SQL comment.
    const statements = sql
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('--'));
    expect(statements).toEqual([]);
  });
});
