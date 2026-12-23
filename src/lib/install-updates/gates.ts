/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  inspectMigrationSql,
  inspectSchemaDiff,
} from "../../../scripts/schema-diff-guard.mjs";
import {
  FREEZE_LABEL,
  SCHEMA_CHANGE_BLOCKED_REASON,
  SCHEMA_CHANGE_BLOCKED_MESSAGE,
  COMPARE_INCOMPLETE_REASON,
  NOT_FORWARD_REASON,
} from "./constants";
import type {
  GitHubPort,
  SchemaInspectResult,
  MigrationDeltaGate,
} from "./types";

// Fail-closed freeze, migration-delta, blessed-ancestor, and strict-forward answers.

/**
 * Additive-only inspection of a single new migration.sql body.
 *
 * Uses the same `inspectSchemaDiff` classifier as `scripts/build.mjs` (unknown
 * / non-additive SQL is rejected) plus `inspectMigrationSql` so destructive
 * statements cannot hide behind a comment. A test that promotes a DROP TABLE
 * migration must fail if this check is removed from the promote path.
 */
export function inspectPromotionSql(sql: string): SchemaInspectResult {
  const additive = inspectSchemaDiff(sql, { exceptions: [] }) as SchemaInspectResult;
  const destructive = inspectMigrationSql(sql) as SchemaInspectResult;
  return {
    safe: Boolean(additive.safe) && Boolean(destructive.safe),
    rejected: [...(additive.rejected ?? []), ...(destructive.rejected ?? [])],
    approved: [...(additive.approved ?? []), ...(destructive.approved ?? [])],
  };
}

export function evaluateFreezeIssues(
  issues: { number: number; title: string; url: string }[],
  opts?: { override?: boolean; authorizer?: string | null },
): { active: boolean; overridden: boolean; message: string } {
  if (!issues.length) {
    return {
      active: false,
      overridden: false,
      message: `Freeze clear — no open issues with label \`${FREEZE_LABEL}\`.`,
    };
  }
  if (opts?.override && opts.authorizer) {
    return {
      active: true,
      overridden: true,
      message: `Freeze ACTIVE (${issues.length} open issue(s) labeled \`${FREEZE_LABEL}\`) but overridden for HOTFIX-now by ${opts.authorizer}.`,
    };
  }
  return {
    active: true,
    overridden: false,
    message: `Freeze ACTIVE — ${issues.length} open issue(s) labeled \`${FREEZE_LABEL}\`. Do not promote while a live event freeze is on.`,
  };
}

/**
 * True when `targetSha` is `releaseSha` or an ancestor of it.
 * Uses GitHub compare(target, release): ahead/identical means release contains target.
 */
export async function isBlessedReleaseAncestor(
  targetSha: string,
  releaseSha: string,
  github: GitHubPort,
): Promise<boolean> {
  if (targetSha === releaseSha) return true;
  const cmp = await github.compare(targetSha, releaseSha);
  if (!cmp) return false;
  return cmp.status === "ahead" || cmp.status === "identical";
}

/**
 * Target must be a strict forward descendant of the currently-serving
 * (blessed-equivalent) commit — not merely *some* blessed ancestor, which
 * would allow a downgrade.
 */
export async function isStrictForwardPromotion(
  fromSha: string | null,
  toSha: string,
  github: GitHubPort,
): Promise<{ ok: true } | { ok: false; reason: string; message: string }> {
  if (!fromSha) {
    return {
      ok: false,
      reason: NOT_FORWARD_REASON,
      message:
        "Could not resolve the currently-serving commit; refusing to promote without a forward baseline.",
    };
  }
  if (fromSha === toSha) {
    return {
      ok: false,
      reason: NOT_FORWARD_REASON,
      message: "Target is not strictly ahead of the currently-serving commit.",
    };
  }
  const cmp = await github.compare(fromSha, toSha);
  if (!cmp) {
    return {
      ok: false,
      reason: COMPARE_INCOMPLETE_REASON,
      message:
        "Could not prove the target is a forward descendant of the currently-serving commit; refusing to promote.",
    };
  }
  if (cmp.status === "ahead" && cmp.aheadBy > 0) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: NOT_FORWARD_REASON,
    message:
      "Update targets must be a strict forward descendant of the currently-serving commit. Refusing a downgrade or diverged pin.",
  };
}

/**
 * Migration-delta gate for promote. ANY change under `prisma/migrations/`
 * is refused — additive included. `scripts/build.mjs` does not run
 * `prisma migrate deploy` against an install's production database, so a
 * schema-changing pin can go READY while the live DB is still on the old
 * schema. Completeness is proven from a recursive git tree of every blob
 * under `prisma/migrations/**` (not just `migration.sql` files, and not the
 * compare file list, which GitHub caps at 300). If completeness cannot be
 * proven — a missing/unreadable tree, a truncated tree, or a truncated
 * compare — fail closed.
 */
export async function evaluateMigrationDeltaGate(
  github: GitHubPort,
  fromSha: string,
  toSha: string,
  _inspectSql?: (sql: string) => SchemaInspectResult,
): Promise<MigrationDeltaGate> {
  const fromIdx = await github.getMigrationFiles(fromSha);
  const toIdx = await github.getMigrationFiles(toSha);
  if (!fromIdx || !toIdx) {
    return {
      ok: false,
      reason: COMPARE_INCOMPLETE_REASON,
      message:
        "Could not inventory prisma/migrations at both commits; refusing to promote on incomplete information.",
    };
  }
  if (fromIdx.truncated || toIdx.truncated) {
    return {
      ok: false,
      reason: COMPARE_INCOMPLETE_REASON,
      message:
        "GitHub truncated the migration file inventory for this comparison; refusing to promote because completeness cannot be proven.",
    };
  }

  const fromMap = new Map(fromIdx.files.map((f) => [f.path, f.sha]));
  const toMap = new Map(toIdx.files.map((f) => [f.path, f.sha]));
  let changed = fromMap.size !== toMap.size;
  if (!changed) {
    for (const [path, sha] of toMap) {
      if (fromMap.get(path) !== sha) {
        changed = true;
        break;
      }
    }
  }
  if (changed) {
    return {
      ok: false,
      reason: SCHEMA_CHANGE_BLOCKED_REASON,
      message: SCHEMA_CHANGE_BLOCKED_MESSAGE,
    };
  }

  const cmp = await github.compare(fromSha, toSha);
  if (!cmp) {
    return {
      ok: false,
      reason: COMPARE_INCOMPLETE_REASON,
      message:
        "Could not compare commits for a migration-delta backstop; refusing to promote.",
    };
  }
  if (cmp.truncated) {
    // Trees already proved the migration inventory is complete for a
    // non-truncated tree fetch, but a truncated compare's file list is not
    // a trustworthy backstop on its own (GitHub caps it, so a real
    // migration path can sit outside the returned window). Fail closed
    // rather than conditionally passing on an incomplete list.
    return {
      ok: false,
      reason: COMPARE_INCOMPLETE_REASON,
      message:
        "GitHub truncated the migration-delta backstop comparison; refusing to promote because completeness cannot be proven.",
    };
  }
  const listed = cmp.files.filter((f) =>
    f.filename.startsWith("prisma/migrations/"),
  );
  if (listed.length > 0) {
    return {
      ok: false,
      reason: SCHEMA_CHANGE_BLOCKED_REASON,
      message: SCHEMA_CHANGE_BLOCKED_MESSAGE,
    };
  }
  return { ok: true };
}
