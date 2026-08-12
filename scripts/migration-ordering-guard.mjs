/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Migration ordering guard for CI (#1276).
 *
 * Prisma applies migrations in lexicographic directory order under
 * prisma/migrations/. Directory names use fixed-width sortable prefixes
 * (conventionally YYYYMMDDHHMMSS_name); Prisma sorts them as strings, not
 * as validated clock times — so the guard mirrors that string order, not
 * wall-clock chronology. Two recurrent failures:
 *
 *   Gate A — a newly added migration directory sorts at or before the
 *            latest directory already on the base branch (out-of-order).
 *   Gate B — a directory that already exists on the base branch is
 *            renamed or deleted (Prisma treats a rename as a brand-new
 *            unapplied migration and re-runs it).
 *
 * Pure functions with no filesystem/git side effects — callers inject
 * directory name lists. The CI workflow lists base vs HEAD via git and
 * calls evaluateMigrationOrdering().
 */

/**
 * True for a bare migration directory name (or a path ending in one).
 * Excludes migration_lock.toml and empty / hidden names.
 *
 * @param {string} name
 * @returns {boolean}
 */
export function isMigrationDirectoryName(name) {
  if (typeof name !== "string" || name.length === 0) return false;
  const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
  if (!base || base === "migration_lock.toml" || base.startsWith(".")) {
    return false;
  }
  return true;
}

/**
 * Normalize a list of names or paths into sorted unique bare directory names.
 * Drops migration_lock.toml and non-directory noise.
 *
 * @param {Iterable<string>} names
 * @returns {string[]}
 */
export function normalizeMigrationDirNames(names) {
  const out = new Set();
  for (const name of names ?? []) {
    if (!isMigrationDirectoryName(name)) continue;
    const base = name.replace(/\\/g, "/").split("/").filter(Boolean).pop();
    if (base) out.add(base);
  }
  return [...out].sort();
}

/**
 * Diff base vs HEAD migration directory sets.
 *
 * @param {Iterable<string>} baseDirs
 * @param {Iterable<string>} headDirs
 * @returns {{
 *   base: string[],
 *   head: string[],
 *   added: string[],
 *   removed: string[],
 *   maxBase: string | null,
 * }}
 */
export function computeMigrationDirDiff(baseDirs, headDirs) {
  const base = normalizeMigrationDirNames(baseDirs);
  const head = normalizeMigrationDirNames(headDirs);
  const baseSet = new Set(base);
  const headSet = new Set(head);
  const added = head.filter((d) => !baseSet.has(d));
  const removed = base.filter((d) => !headSet.has(d));
  const maxBase = base.length === 0 ? null : base[base.length - 1];
  return { base, head, added, removed, maxBase };
}

/**
 * Gate A: newly added directories that sort at or before maxBase.
 * When there are zero base migrations, nothing is out of order.
 *
 * @param {Iterable<string>} added
 * @param {string | null | undefined} maxBase
 * @returns {string[]}
 */
export function findOutOfOrderMigrations(added, maxBase) {
  if (maxBase == null || maxBase === "") return [];
  const names = normalizeMigrationDirNames(added);
  return names.filter((name) => name <= maxBase);
}

/**
 * Gate B: directories present at base but missing at HEAD (delete or rename).
 *
 * @param {Iterable<string>} removed
 * @returns {string[]}
 */
export function findRemovedMigrations(removed) {
  return normalizeMigrationDirNames(removed);
}

/**
 * Run Gate A + Gate B over base/HEAD directory name lists.
 *
 * @param {{ baseDirs: Iterable<string>, headDirs: Iterable<string> }} input
 * @returns {{
 *   ok: boolean,
 *   base: string[],
 *   head: string[],
 *   added: string[],
 *   removed: string[],
 *   maxBase: string | null,
 *   outOfOrder: string[],
 * }}
 */
export function evaluateMigrationOrdering({ baseDirs, headDirs }) {
  const diff = computeMigrationDirDiff(baseDirs, headDirs);
  const outOfOrder = findOutOfOrderMigrations(diff.added, diff.maxBase);
  const removed = findRemovedMigrations(diff.removed);
  return {
    ok: outOfOrder.length === 0 && removed.length === 0,
    base: diff.base,
    head: diff.head,
    added: diff.added,
    removed,
    maxBase: diff.maxBase,
    outOfOrder,
  };
}

/**
 * Human-readable error lines for CI (::error:: prefix applied by caller).
 * Each line names the offending directory and the corrective action.
 *
 * @param {{
 *   outOfOrder?: string[],
 *   removed?: string[],
 *   maxBase?: string | null,
 * }} result
 * @returns {string[]}
 */
export function formatMigrationOrderingErrors(result) {
  const lines = [];
  const maxBase = result.maxBase ?? null;
  for (const name of result.outOfOrder ?? []) {
    lines.push(
      `Out-of-order migration directory "${name}" sorts at or before the latest base migration "${maxBase}". ` +
        `Prisma applies migrations in lexicographic directory order, so this would break the apply sequence. ` +
        `Rename the new directory to a timestamp strictly after "${maxBase}" (YYYYMMDDHHMMSS_name).`,
    );
  }
  for (const name of result.removed ?? []) {
    lines.push(
      `Tracked migration directory "${name}" is missing from HEAD (deleted or renamed). ` +
        `Migrations are permanent additive history — never rename or delete a directory that already landed on the base branch. ` +
        `If this PR predates "${name}", rebase or merge the current base branch first. ` +
        `Otherwise restore "${name}" and, if the SQL must change, add a new forward migration instead.`,
    );
  }
  return lines;
}
