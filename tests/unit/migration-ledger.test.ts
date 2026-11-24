/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  assertMigrationLedger,
  migrationDirectoryNames,
} from "../helpers/migration-ledger";
import type { MigrationLedgerRow } from "../helpers/migration-ledger";

function row(
  name: string,
  overrides: Partial<MigrationLedgerRow> = {},
): MigrationLedgerRow {
  return {
    migration_name: name,
    finished_at: new Date("2026-01-01T00:00:00Z"),
    rolled_back_at: null,
    ...overrides,
  };
}

describe("migration ledger", () => {
  it("keeps only immediate migration directory names, sorted", () => {
    expect(
      migrationDirectoryNames([
        "migration_lock.toml",
        "20260102_second",
        "notes.md",
        "20260101_first",
        "not_a_migration",
        "123_ok",
      ]),
    ).toEqual(["123_ok", "20260101_first", "20260102_second"]);
  });

  it("accepts a matching ledger in any order", () => {
    expect(() =>
      assertMigrationLedger(
        ["20260102_second", "20260101_first"],
        [row("20260101_first"), row("20260102_second")],
      ),
    ).not.toThrow();
  });

  it("fails when the migrations directory has no matching names", () => {
    expect(() => assertMigrationLedger([], [])).toThrow(/empty ledger/);
    expect(() => assertMigrationLedger(["migration_lock.toml"], [])).toThrow(
      /does not match/,
    );
  });

  it("fails when the database has an extra or missing migration", () => {
    expect(() =>
      assertMigrationLedger(["20260101_first"], [row("20260101_first"), row("20260102_extra")]),
    ).toThrow(/migration ledger mismatch/);
    expect(() =>
      assertMigrationLedger(
        ["20260101_first", "20260102_second"],
        [row("20260101_first")],
      ),
    ).toThrow(/migration ledger mismatch/);
  });

  it("does not treat one newline-containing name as several ledger rows", () => {
    // `[^/]` matches a newline, and joining on "\\n" makes "1_a\\n2_b"
    // look identical to the two names "1_a" and "2_b".
    expect(() =>
      assertMigrationLedger(["1_a\n2_b"], [row("1_a"), row("2_b")]),
    ).toThrow(/migration ledger mismatch/);
    expect(() =>
      assertMigrationLedger(
        ["1_a", "2_b"],
        [row("1_a\n2_b")],
      ),
    ).toThrow(/migration ledger mismatch/);
  });

  it("fails when a row is unfinished, rolled back, or duplicated", () => {
    expect(() =>
      assertMigrationLedger(["20260101_first"], [row("20260101_first", { finished_at: null })]),
    ).toThrow(/null finished_at/);
    expect(() =>
      assertMigrationLedger(
        ["20260101_first"],
        [row("20260101_first", { rolled_back_at: new Date("2026-02-01T00:00:00Z") })],
      ),
    ).toThrow(/rolled_back_at/);
    expect(() =>
      assertMigrationLedger(
        ["20260101_first", "20260101_first"],
        [row("20260101_first"), row("20260101_first")],
      ),
    ).toThrow(/2 rows/);
  });
});
