/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Compare committed Prisma migration directories with `_prisma_migrations`.
 * An empty directory set is a failure: a missing ledger must not look applied.
 */

const MIGRATION_DIRECTORY = /^\d+_[^/]+$/;

export type MigrationLedgerRow = {
  migration_name: string;
  finished_at: Date | string | null;
  rolled_back_at: Date | string | null;
};

/**
 * Immediate child directory names that are Prisma migrations.
 * `migration_lock.toml` and any other non-matching name are excluded.
 */
export function migrationDirectoryNames(entries: readonly string[]): string[] {
  return entries.filter((name) => MIGRATION_DIRECTORY.test(name)).sort();
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Throw unless the sorted directory-name set equals the sorted
 * `migration_name` set, each name appears once, `finished_at` is set,
 * and `rolled_back_at` is null.
 */
export function assertMigrationLedger(
  directoryNames: readonly string[],
  rows: readonly MigrationLedgerRow[],
): void {
  const expected = [...directoryNames].sort();
  if (expected.length === 0) {
    throw new Error(
      "prisma/migrations has no directories matching ^\\d+_[^/]+$; refusing to treat an empty ledger as applied",
    );
  }
  for (const name of expected) {
    if (!MIGRATION_DIRECTORY.test(name)) {
      throw new Error(
        `migration directory ${name} does not match ^\\d+_[^/]+$`,
      );
    }
  }

  const actual = rows.map((row) => row.migration_name).sort();
  if (!sameNames(expected, actual)) {
    throw new Error(
      `migration ledger mismatch\nexpected:\n${expected.join("\n")}\nactual:\n${actual.join("\n")}`,
    );
  }

  const seen = new Map<string, number>();
  for (const row of rows) {
    seen.set(row.migration_name, (seen.get(row.migration_name) ?? 0) + 1);
    if (row.finished_at == null) {
      throw new Error(`migration ${row.migration_name} has null finished_at`);
    }
    if (row.rolled_back_at != null) {
      throw new Error(`migration ${row.migration_name} has rolled_back_at set`);
    }
  }
  for (const [name, count] of seen) {
    if (count !== 1) {
      throw new Error(`migration ${name} has ${count} rows; expected exactly one`);
    }
  }
}
