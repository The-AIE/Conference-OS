/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { CUSTOMER_PIN_BRANCH_PATTERN } from "./constants";
import type { GitHubCommit } from "./types";

// Pure sha, message, skew, and same-code helpers.

export function isCustomerPinBranch(
  pinBranch: string | null | undefined,
): pinBranch is string {
  return typeof pinBranch === "string" && CUSTOMER_PIN_BRANCH_PATTERN.test(pinBranch);
}

export function shortSha(sha: string | null | undefined): string | null {
  const trimmed = sha?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 7);
}

export function formatSkewAge(ageMs: number): string {
  if (ageMs < 0) ageMs = 0;
  const days = Math.floor(ageMs / 86_400_000);
  const hours = Math.floor(ageMs / 3_600_000);
  if (days >= 2) return `${days} days`;
  if (days === 1) return "1 day";
  if (hours >= 2) return `${hours} hours`;
  if (hours === 1) return "1 hour";
  return "less than an hour";
}

export function plainCommitMessage(message: string): string {
  const first = message.split("\n")[0]?.trim() ?? "";
  return first.replace(
    /^(feat|fix|chore|docs|refactor|test|style|perf|build|ci)(\([^)]+\))?:\s*/i,
    "",
  );
}

export function isPromoteMarkerMessage(message: string): boolean {
  return /^chore\([^)]+\):\s*promote\b/i.test(message.split("\n")[0] ?? "");
}

/**
 * Marker commits parent the blessed SHA. Running identity for comparison is
 * that parent when the commit is a promotion marker; otherwise the SHA itself.
 */
export function blessedEquivalentSha(commit: GitHubCommit | null, fallbackSha: string | null): string | null {
  if (!commit) return fallbackSha;
  if (isPromoteMarkerMessage(commit.message) && commit.parentShas[0]) {
    return commit.parentShas[0];
  }
  return commit.sha;
}

function sameCode(running: GitHubCommit | null, available: GitHubCommit | null): boolean {
  if (!running || !available) return false;
  if (running.sha === available.sha) return true;
  if (running.treeSha && available.treeSha && running.treeSha === available.treeSha) {
    return true;
  }
  const equiv = blessedEquivalentSha(running, running.sha);
  return Boolean(equiv && equiv === available.sha);
}

export { sameCode };
