/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import { evaluateMigrationOrdering } from "../../scripts/migration-ordering-guard.mjs";
import {
  evaluateReconciliation,
  parseReconciliationManifest,
  sha256Hex,
} from "../../scripts/migration-ordering-reconciliation.mjs";

const INSTALL = "20261219120000_installation_foundation";
const UP_A = "20261201000000_upstream_a";
const UP_B = "20261210000000_upstream_b";
const OLD = "20261101000000_shared";

const sql: Record<string, string> = {
  [INSTALL]: "-- installation only\n",
  [UP_A]: "-- upstream a\n",
  [UP_B]: "-- upstream b\n",
  [OLD]: "-- shared\n",
};

function manifest(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    version: 1,
    reconciliations: [
      {
        appliedAfter: INSTALL,
        appliedAfterDigest: sha256Hex(sql[INSTALL]),
        migrations: {
          [UP_A]: sha256Hex(sql[UP_A]),
          [UP_B]: sha256Hex(sql[UP_B]),
        },
        evidence: "clean install and upgrade rehearsed on isolated Postgres",
        ...overrides,
      },
    ],
  });
}

function run(text: string | null, opts: { base?: string[]; head?: string[]; headSql?: Record<string, string>; baseSql?: Record<string, string> } = {}) {
  const base = opts.base ?? [OLD, INSTALL];
  const head = opts.head ?? [OLD, UP_A, UP_B, INSTALL];
  const ordering = evaluateMigrationOrdering({ baseDirs: base, headDirs: head });
  const parsed = parseReconciliationManifest(text);
  const headSql = { ...sql, ...(opts.headSql ?? {}) };
  const baseSql = { ...sql, ...(opts.baseSql ?? {}) };
  const evaluation = evaluateReconciliation({
    baseDirs: ordering.base,
    outOfOrder: ordering.outOfOrder,
    reconciliations: parsed.reconciliations,
    manifestErrors: parsed.errors,
    readHeadSql: (dir: string) => headSql[dir] ?? null,
    readBaseSql: (dir: string) => baseSql[dir] ?? null,
  });
  return { ordering, evaluation };
}

describe("migration ordering reconciliation (#824)", () => {
  it("flags the synced upstream migrations as out of order without a manifest", () => {
    const { ordering } = run(null);
    expect(ordering.outOfOrder).toEqual([UP_A, UP_B]);
  });

  it("accepts declared upstream migrations pinned by sha256", () => {
    const { evaluation } = run(manifest());
    expect(evaluation.reconciled).toEqual([UP_A, UP_B]);
    expect(evaluation.rejected).toEqual([]);
    expect(evaluation.errors).toEqual([]);
  });

  it("rejects an out-of-order migration that is not declared", () => {
    const extra = "20261215000000_undeclared";
    const { evaluation } = run(manifest(), {
      head: [OLD, UP_A, UP_B, extra, INSTALL],
      headSql: { [extra]: "-- extra\n" },
    });
    expect(evaluation.rejected).toEqual([extra]);
  });

  it("rejects a declared migration whose SQL differs from the pinned sha256", () => {
    const { evaluation } = run(manifest(), { headSql: { [UP_A]: "-- edited\n" } });
    expect(evaluation.rejected).toEqual([UP_A]);
    expect(evaluation.errors.join("\n")).toContain("does not match its declared sha256");
  });

  it("rejects when the installation migration was edited", () => {
    const { evaluation } = run(manifest(), { headSql: { [INSTALL]: "-- changed\n" } });
    expect(evaluation.reconciled).toEqual([]);
    expect(evaluation.errors.join("\n")).toContain("was edited");
  });

  it("rejects when an undeclared base migration sorts after the added one", () => {
    const later = "20261205000000_other_installation_change";
    const { evaluation } = run(manifest(), {
      base: [OLD, later, INSTALL],
      head: [OLD, UP_A, UP_B, later, INSTALL],
      baseSql: { [later]: "-- later\n" },
      headSql: { [later]: "-- later\n" },
    });
    expect(evaluation.rejected).toContain(UP_A);
    expect(evaluation.errors.join("\n")).toContain("not declared");
  });

  it("rejects a declaration that names a migration already on the base branch", () => {
    // Review finding on #849: listing an existing later base migration as
    // out-of-order skipped it in the undeclared-later check without ever
    // validating its digest.
    const later = "20261205000000_other_installation_change";
    const text = manifest({
      migrations: {
        [UP_A]: sha256Hex(sql[UP_A]),
        [UP_B]: sha256Hex(sql[UP_B]),
        [later]: sha256Hex("-- later\n"),
      },
    });
    const { evaluation } = run(text, {
      base: [OLD, later, INSTALL],
      head: [OLD, UP_A, UP_B, later, INSTALL],
      baseSql: { [later]: "-- later\n" },
      headSql: { [later]: "-- later\n" },
    });
    expect(evaluation.rejected).toContain(UP_A);
    expect(evaluation.errors.join("\n")).toContain("already on the base branch");
  });

  it("fails closed on a malformed manifest", () => {
    const { evaluation } = run("{not json");
    expect(evaluation.reconciled).toEqual([]);
    expect(evaluation.rejected).toEqual([UP_A, UP_B]);
    expect(evaluation.errors.join("\n")).toContain("not valid JSON");
  });

  it("fails closed when evidence is missing", () => {
    const parsed = parseReconciliationManifest(manifest({ evidence: "" }));
    expect(parsed.errors.join("\n")).toContain("evidence");
  });

  it("rejects a declaration whose migration does not sort before appliedAfter", () => {
    const parsed = parseReconciliationManifest(
      manifest({ migrations: { "20261220000000_after": sha256Hex("x") } }),
    );
    expect(parsed.errors.join("\n")).toContain("does not sort before");
  });
});
