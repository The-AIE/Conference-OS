/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

// Review evidence is exact-head by design: any push or rebase invalidates it
// (`docs/runbooks/three-role-pr-workflow.md`). That is correct for *content*
// changes and wasteful for a clean rebase, where the reviewed contribution is
// byte-for-byte unchanged and only the base moved underneath it. Measured on
// PRs #976-#1030, 19% of merged PRs had to be reviewed at two or more heads,
// almost entirely from restacks forced by serialized merges.
//
// This module decides, from authenticated GitHub compare data only, whether a
// prior head's review still describes the current head. It carries evidence
// forward only when both hold:
//
//   1. Identical contribution. Every file the pull request touches has the same
//      status, path, resulting blob SHA, and git tree mode/type at both heads,
//      and the touched file set is identical. Blob SHAs are content hashes
//      GitHub computes, are present even when a patch is omitted for size, and
//      cannot be forged by PR content; mode/type comes from the heads' git trees
//      because the compare payload omits it, and a mode-only change (executable
//      bit, regular-file/symlink flip) is a real change with an unchanged blob.
//   2. No base movement under those files, in the forward direction only. The
//      old merge base must be a strict ancestor of the current one, and nothing
//      the base branch gained between them may touch any file the pull request
//      touches. A `behind`/`diverged` comparison reports an empty file list,
//      which must never be read as "nothing moved".
//
// Rule 2 is a deliberately conservative proxy, not a proof: two changes to
// *different* files can still interact semantically, so a carried review can in
// principle miss a cross-file conflict that a fresh review would catch. The
// bound on that risk is that the reviewed lines are unchanged and nothing under
// them moved; anything stronger (a semantic re-analysis) is a fresh review.
// Everything ambiguous fails closed to "no carryover", which is the current
// behavior, so the worst case of a bug here is the treadmill we have today.

import { createHash } from "node:crypto";

// GitHub truncates compare responses: `files` is capped at 300 entries and the
// commit list at 250. A truncated response cannot prove set equality, so it
// disqualifies carryover instead of silently comparing a prefix.
const COMPARE_FILE_LIMIT = 300;

function normalizeSha(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isFullSha(value) {
  return /^[0-9a-f]{40}$/.test(normalizeSha(value));
}

function comparableFiles(compare, treeIndex) {
  const files = compare?.files;
  if (!Array.isArray(files)) return null;
  if (files.length >= COMPARE_FILE_LIMIT) return null;
  const rows = [];
  for (const file of files) {
    const filename = typeof file?.filename === "string" ? file.filename : "";
    const status = typeof file?.status === "string" ? file.status : "";
    const blob = normalizeSha(file?.sha);
    if (!filename || !status) return null;
    // A removed file has no resulting blob; every other status must expose one,
    // otherwise the entry cannot be compared by content.
    if (status !== "removed" && !isFullSha(blob)) return null;
    const previous =
      typeof file?.previous_filename === "string" ? file.previous_filename : "";
    let entry = "";
    if (treeIndex !== undefined && status !== "removed") {
      // The compare payload carries no mode/type, so a mode-only change is
      // invisible to it. The caller supplies the head's git tree; a path the
      // compare lists but the tree does not describe cannot be proven unchanged.
      const found = treeIndex?.get?.(filename);
      if (typeof found !== "string" || found.length === 0) return null;
      entry = found;
    }
    // JSON-encode the row array so control characters (tab/newline) inside
    // filename or previous_filename are escaped rather than colliding with
    // field delimiters or row separators.
    rows.push(JSON.stringify([status, filename, previous, blob, entry]));
  }
  return rows.sort();
}

/**
 * Build the mode/type index this module compares from a GitHub git-tree payload
 * (`repos/{repo}/git/trees/{sha}?recursive=1`). Returns null when the tree is
 * missing or truncated, since a truncated tree cannot prove a path's mode.
 */
export function treeModeIndex(tree) {
  const entries = tree?.tree;
  if (!Array.isArray(entries) || tree?.truncated === true) return null;
  const index = new Map();
  for (const entry of entries) {
    const path = typeof entry?.path === "string" ? entry.path : "";
    const mode = typeof entry?.mode === "string" ? entry.mode : "";
    const type = typeof entry?.type === "string" ? entry.type : "";
    const sha = normalizeSha(entry?.sha);
    if (!path || !mode || !type || !isFullSha(sha) || type === "tree") continue;
    index.set(path, `${mode}:${type}:${sha}`);
  }
  return index;
}

/**
 * Content fingerprint of what a pull-request head contributes: the sorted set of
 * touched paths with their statuses, resulting blob SHAs, and — when a tree index
 * is supplied — their git mode/type. Returns null when the payload cannot be
 * fingerprinted (truncated, malformed, missing a blob SHA, or naming a touched
 * path the tree index does not describe), which callers must treat as "not
 * comparable".
 */
export function contributionFingerprint(compare, treeIndex) {
  const rows = comparableFiles(compare, treeIndex);
  if (rows === null) return null;
  const digest = createHash("sha256");
  digest.update(rows.join("\n"));
  return `sha256:${digest.digest("hex")}`;
}

export function touchedPaths(compare) {
  const files = Array.isArray(compare?.files) ? compare.files : [];
  const paths = new Set();
  for (const file of files) {
    if (typeof file?.filename === "string" && file.filename) {
      paths.add(file.filename);
    }
    if (
      typeof file?.previous_filename === "string" &&
      file.previous_filename
    ) {
      paths.add(file.previous_filename);
    }
  }
  return paths;
}

function mergeBaseSha(compare) {
  return normalizeSha(compare?.merge_base_commit?.sha);
}

/**
 * Decide whether review evidence recorded against `candidate` still describes
 * `current`. Both arguments are `repos/{repo}/compare/{base}...{sha}` payloads
 * for the same base branch. `baseMovement` is the compare payload between the
 * two merge bases, or null when the merge bases are identical.
 *
 * Returns `{ carried: boolean, reason: string }`.
 */
export function evidenceCarriesForward({
  current,
  candidate,
  baseMovement,
  currentTree,
  candidateTree,
}) {
  if (!currentTree || !candidateTree) {
    return {
      carried: false,
      reason:
        "the git tree for one of the two heads is unavailable or truncated, so file modes cannot be proven identical",
    };
  }
  const currentFingerprint = contributionFingerprint(current, currentTree);
  const candidateFingerprint = contributionFingerprint(
    candidate,
    candidateTree
  );
  if (currentFingerprint === null || candidateFingerprint === null) {
    return {
      carried: false,
      reason:
        "compare data is truncated, missing a resulting blob SHA, or names a path the head's git tree does not describe, so the two heads' contributions cannot be proven identical",
    };
  }
  if (currentFingerprint !== candidateFingerprint) {
    return {
      carried: false,
      reason: "the two heads contribute different content",
    };
  }

  const currentBase = mergeBaseSha(current);
  const candidateBase = mergeBaseSha(candidate);
  if (!isFullSha(currentBase) || !isFullSha(candidateBase)) {
    return {
      carried: false,
      reason: "compare data did not resolve a merge base for both heads",
    };
  }
  if (currentBase === candidateBase) {
    return {
      carried: true,
      reason:
        "identical contributed content on the same merge base (committer-only re-commit); no base movement to inspect",
    };
  }

  if (baseMovement === null || baseMovement === undefined) {
    return {
      carried: false,
      reason:
        "the merge base moved but the base-branch movement could not be inspected",
    };
  }
  // GitHub reports `behind` (with an empty `files` list) when the second SHA is
  // an ancestor of the first, and `diverged` when the two bases have split. Both
  // shapes would otherwise read as "the base moved but touched nothing". Only a
  // strictly forward move — `ahead`, whose own merge base is the reviewed base —
  // proves the current base contains everything the reviewed base did.
  const movementStatus =
    typeof baseMovement?.status === "string" ? baseMovement.status : "";
  if (
    movementStatus !== "ahead" ||
    mergeBaseSha(baseMovement) !== candidateBase
  ) {
    return {
      carried: false,
      reason: `the base branch did not move strictly forward between the two merge bases (comparison status ${
        movementStatus || "unknown"
      }), so the reviewed base is not contained in the current one`,
    };
  }
  const movedPaths = comparableFiles(baseMovement);
  if (movedPaths === null) {
    return {
      carried: false,
      reason:
        "base-branch movement between the two merge bases is too large to inspect, so overlap with this pull request cannot be ruled out",
    };
  }
  const contributed = touchedPaths(current);
  const overlap = [...touchedPaths(baseMovement)].filter((path) =>
    contributed.has(path)
  );
  if (overlap.length > 0) {
    return {
      carried: false,
      reason: `the base branch changed ${overlap.length} file(s) this pull request also touches (${overlap
        .slice(0, 3)
        .join(", ")})`,
    };
  }

  return {
    carried: true,
    reason:
      "identical contributed content and no base-branch movement under any touched file",
  };
}

/**
 * Resolve which prior head SHAs the current head may inherit review evidence
 * from. `fetchCompare(basish, headish)` must return the authenticated GitHub
 * compare payload, or null when the comparison is unavailable.
 */
export async function resolveEquivalentHeads({
  baseRef,
  headSha,
  candidateShas,
  fetchCompare,
  // `fetchTreeIndex(sha)` must return the mode/type index for a head's git tree
  // (see `treeModeIndex`), or null when it is unavailable or truncated. Omitting
  // it means no head can be proven mode-identical, so nothing carries.
  fetchTreeIndex,
}) {
  const normalizedHead = normalizeSha(headSha);
  const candidates = [
    ...new Set(
      (candidateShas ?? [])
        .map(normalizeSha)
        .filter((sha) => isFullSha(sha) && sha !== normalizedHead)
    ),
  ];
  if (!isFullSha(normalizedHead) || candidates.length === 0 || !baseRef) {
    return { equivalentHeads: [], decisions: [] };
  }

  if (typeof fetchTreeIndex !== "function") {
    return {
      equivalentHeads: [],
      decisions: candidates.map((sha) => ({
        sha,
        carried: false,
        reason:
          "no git-tree source was supplied, so file modes cannot be proven identical",
      })),
    };
  }

  const current = await fetchCompare(baseRef, normalizedHead);
  if (!current) {
    return {
      equivalentHeads: [],
      decisions: candidates.map((sha) => ({
        sha,
        carried: false,
        reason: "the current head could not be compared against the base branch",
      })),
    };
  }

  const currentTree = await fetchTreeIndex(normalizedHead);

  const decisions = [];
  for (const sha of candidates) {
    const candidate = await fetchCompare(baseRef, sha);
    if (!candidate) {
      decisions.push({
        sha,
        carried: false,
        reason: "the prior head could not be compared against the base branch",
      });
      continue;
    }
    const currentBase = mergeBaseSha(current);
    const candidateBase = mergeBaseSha(candidate);
    const baseMovement =
      isFullSha(currentBase) &&
      isFullSha(candidateBase) &&
      currentBase !== candidateBase
        ? await fetchCompare(candidateBase, currentBase)
        : null;
    const decision = evidenceCarriesForward({
      current,
      candidate,
      baseMovement,
      currentTree,
      candidateTree: await fetchTreeIndex(sha),
    });
    decisions.push({ sha, ...decision });
  }

  return {
    equivalentHeads: decisions
      .filter((decision) => decision.carried)
      .map((decision) => decision.sha),
    decisions,
  };
}
