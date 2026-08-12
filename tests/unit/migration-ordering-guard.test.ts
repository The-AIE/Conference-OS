/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  computeMigrationDirDiff,
  evaluateMigrationOrdering,
  findOutOfOrderMigrations,
  findRemovedMigrations,
  formatMigrationOrderingErrors,
  isMigrationDirectoryName,
  normalizeMigrationDirNames,
} from "../../scripts/migration-ordering-guard.mjs";

/** Real-style fixed-width timestamps (YYYYMMDDHHMMSS_name), matching this repo. */
const BASE_LATEST = "20260809120000_existing";
const BASE_OLDER = "20260808100000_older";
const IN_ORDER_ADD = "20260810150000_new_feature";
/** Sorts before BASE_LATEST by date portion only — the real incident class. */
const OUT_OF_ORDER_ADD = "20260805000000_too_early";

describe("migration-ordering-guard (#1276)", () => {
  describe("normalizeMigrationDirNames", () => {
    it("drops migration_lock.toml, empty, and hidden names", () => {
      expect(
        normalizeMigrationDirNames([
          "migration_lock.toml",
          ".gitkeep",
          "",
          BASE_LATEST,
          `prisma/migrations/${BASE_OLDER}`,
        ]),
      ).toEqual([BASE_OLDER, BASE_LATEST]);
    });

    it("isMigrationDirectoryName rejects lockfile and accepts dirs", () => {
      expect(isMigrationDirectoryName("migration_lock.toml")).toBe(false);
      expect(isMigrationDirectoryName(BASE_LATEST)).toBe(true);
    });
  });

  describe("Gate A — out-of-order adds", () => {
    it("does NOT fire on an in-order add lexicographically after all base dirs", () => {
      const result = evaluateMigrationOrdering({
        baseDirs: [BASE_OLDER, BASE_LATEST],
        headDirs: [BASE_OLDER, BASE_LATEST, IN_ORDER_ADD],
      });
      expect(result.ok).toBe(true);
      expect(result.outOfOrder).toEqual([]);
      expect(result.added).toEqual([IN_ORDER_ADD]);
      expect(result.maxBase).toBe(BASE_LATEST);
      // Would fail if findOutOfOrderMigrations always returned every add.
      expect(findOutOfOrderMigrations([IN_ORDER_ADD], BASE_LATEST)).toEqual([]);
    });

    it("flags an added directory that sorts before an existing one by date only", () => {
      // Incident class 1: base has 20260809120000_x, PR adds 20260805000000_y.
      const result = evaluateMigrationOrdering({
        baseDirs: [BASE_LATEST],
        headDirs: [BASE_LATEST, OUT_OF_ORDER_ADD],
      });
      expect(result.ok).toBe(false);
      expect(result.outOfOrder).toEqual([OUT_OF_ORDER_ADD]);
      expect(OUT_OF_ORDER_ADD <= BASE_LATEST).toBe(true);
      // Guard logic under test — deleting findOutOfOrderMigrations filter would fail this.
      expect(findOutOfOrderMigrations([OUT_OF_ORDER_ADD], BASE_LATEST)).toEqual(
        [OUT_OF_ORDER_ADD],
      );
    });

    it("flags multiple adds when one is out-of-order", () => {
      const result = evaluateMigrationOrdering({
        baseDirs: [BASE_OLDER, BASE_LATEST],
        headDirs: [BASE_OLDER, BASE_LATEST, OUT_OF_ORDER_ADD, IN_ORDER_ADD],
      });
      expect(result.ok).toBe(false);
      expect(result.outOfOrder).toEqual([OUT_OF_ORDER_ADD]);
      expect(result.added).toEqual([OUT_OF_ORDER_ADD, IN_ORDER_ADD]);
    });

    it("flags an add with the same fixed-width prefix but earlier suffix than maxBase", () => {
      // Same sortable prefix, earlier suffix letter — strictly before maxBase
      // under string compare (not true equality of the full directory name).
      const samePrefixEarlier = "20260809120000_aaa";
      const samePrefixLater = "20260809120000_zzz";
      expect(samePrefixEarlier < samePrefixLater).toBe(true);
      expect(
        findOutOfOrderMigrations([samePrefixEarlier], samePrefixLater),
      ).toEqual([samePrefixEarlier]);
    });

    it("flags an add that equals maxBase exactly (name <= maxBase includes equality)", () => {
      // Direct equality boundary: changing the guard from `<=` to `<` must
      // fail this test. findOutOfOrderMigrations([X], X) must return [X].
      const exact = "20260809120000_existing";
      expect(findOutOfOrderMigrations([exact], exact)).toEqual([exact]);
    });

    it("allows any add when base has zero migrations", () => {
      const result = evaluateMigrationOrdering({
        baseDirs: [],
        headDirs: [OUT_OF_ORDER_ADD, "migration_lock.toml"],
      });
      expect(result.ok).toBe(true);
      expect(result.maxBase).toBeNull();
      expect(result.outOfOrder).toEqual([]);
      expect(result.added).toEqual([OUT_OF_ORDER_ADD]);
      expect(findOutOfOrderMigrations([OUT_OF_ORDER_ADD], null)).toEqual([]);
    });

    it("uses lexicographic order matching Prisma (fixed-width sortable prefixes)", () => {
      // Repo names use fixed-width sortable prefixes (conventionally
      // YYYYMMDDHHMMSS_name). Prisma applies them in lexicographic string
      // order — not as validated clock times (some historical dirs use
      // hour portions outside 00–23). The guard mirrors that string order.
      // A formatting inconsistency that is still representable: a 13-digit
      // prefix can sort after a longer 14-digit one under string compare
      // even when a human might read it as "earlier" — Prisma would apply
      // that same string order. Document that we mirror Prisma, not numeric
      // or chronological parse.
      const thirteenDigit = "2026080912000_short"; // 13 digits then _
      const fourteenDigit = "20260809120000_full";
      // At the first differing character: '_' (95) vs '0' (48) → thirteen > fourteen.
      expect(thirteenDigit > fourteenDigit).toBe(true);
      // So adding the 13-digit name after a 14-digit maxBase is Gate-A clean
      // under Prisma's lex order (even though the digit run looks "shorter").
      expect(findOutOfOrderMigrations([thirteenDigit], fourteenDigit)).toEqual(
        [],
      );
      // Conversely, adding a 14-digit name when maxBase is the 13-digit form
      // is flagged because fourteen < thirteen under string compare.
      expect(findOutOfOrderMigrations([fourteenDigit], thirteenDigit)).toEqual([
        fourteenDigit,
      ]);
    });
  });

  describe("Gate B — remove / rename of tracked migrations", () => {
    it("flags an outright delete with no replacement", () => {
      const result = evaluateMigrationOrdering({
        baseDirs: [BASE_OLDER, BASE_LATEST],
        headDirs: [BASE_LATEST],
      });
      expect(result.ok).toBe(false);
      expect(result.removed).toEqual([BASE_OLDER]);
      expect(result.outOfOrder).toEqual([]);
      expect(findRemovedMigrations([BASE_OLDER])).toEqual([BASE_OLDER]);
    });

    it("flags a rename (old name gone + new name added)", () => {
      const renamedTo = "20260810160000_renamed_copy";
      const result = evaluateMigrationOrdering({
        baseDirs: [BASE_OLDER, BASE_LATEST],
        headDirs: [BASE_OLDER, renamedTo],
      });
      expect(result.ok).toBe(false);
      expect(result.removed).toEqual([BASE_LATEST]);
      // New name is in-order vs remaining maxBase (BASE_OLDER), so Gate A
      // alone would pass — Gate B is what catches the rename.
      expect(result.outOfOrder).toEqual([]);
      expect(result.added).toEqual([renamedTo]);
    });

    it("flags rename to an out-of-order name under both gates", () => {
      const result = evaluateMigrationOrdering({
        baseDirs: [BASE_OLDER, BASE_LATEST],
        headDirs: [BASE_OLDER, OUT_OF_ORDER_ADD],
      });
      expect(result.ok).toBe(false);
      expect(result.removed).toEqual([BASE_LATEST]);
      // maxBase after normalize is still computed from base, not head.
      expect(result.maxBase).toBe(BASE_LATEST);
      expect(result.outOfOrder).toEqual([OUT_OF_ORDER_ADD]);
    });
  });

  describe("computeMigrationDirDiff", () => {
    it("computes added, removed, and maxBase", () => {
      const diff = computeMigrationDirDiff(
        [BASE_OLDER, BASE_LATEST, "migration_lock.toml"],
        [BASE_LATEST, IN_ORDER_ADD],
      );
      expect(diff.added).toEqual([IN_ORDER_ADD]);
      expect(diff.removed).toEqual([BASE_OLDER]);
      expect(diff.maxBase).toBe(BASE_LATEST);
    });
  });

  describe("formatMigrationOrderingErrors", () => {
    it("names offending directories and corrective action", () => {
      const lines = formatMigrationOrderingErrors({
        maxBase: BASE_LATEST,
        outOfOrder: [OUT_OF_ORDER_ADD],
        removed: [BASE_OLDER],
      });
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain(OUT_OF_ORDER_ADD);
      expect(lines[0]).toContain(BASE_LATEST);
      expect(lines[0]).toMatch(/Rename the new directory/i);
      expect(lines[1]).toContain(BASE_OLDER);
      expect(lines[1]).toMatch(/never rename or delete/i);
      expect(lines[1]).toMatch(/rebase or merge the current base branch/i);
    });
  });
});
