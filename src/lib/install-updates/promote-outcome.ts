/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type {
  PromoteOk,
  GitHubCommit,
  GitHubPort,
} from "./types";
import {
  shortSha,
  isPromoteMarkerMessage,
  blessedEquivalentSha,
  sameCode,
} from "./format";

// Detect an in-flight or finished promotion and confirm the pin after PATCH.

/**
 * If the pin or the running deploy already matches `targetSha` (including
 * a promotion marker whose parent is the target), return that outcome
 * instead of writing a second marker.
 */
export async function existingPromotionOutcome(args: {
  github: GitHubPort;
  pinBranch: string;
  targetSha: string;
  runningSha: string | null;
  runningCommit: GitHubCommit | null;
  targetCommit: GitHubCommit;
}): Promise<PromoteOk | null> {
  const { github, pinBranch, targetSha, runningSha, runningCommit, targetCommit } =
    args;

  if (sameCode(runningCommit, targetCommit)) {
    return {
      ok: true,
      state: "up_to_date",
      previousSha: runningSha,
      targetSha,
      promotionSha: null,
      pinBranch,
      message: "Already up to date — no pin change.",
    };
  }

  const pinSha = await github.getRef(pinBranch);
  if (!pinSha) return null;
  const pinCommit = await github.getCommit(pinSha);
  if (!pinCommit) return null;

  const pinBlessed = blessedEquivalentSha(pinCommit, pinSha);
  if (pinBlessed === targetSha || pinCommit.sha === targetSha) {
    if (sameCode(runningCommit, pinCommit) || sameCode(runningCommit, targetCommit)) {
      return {
        ok: true,
        state: "up_to_date",
        previousSha: runningSha,
        targetSha,
        promotionSha: isPromoteMarkerMessage(pinCommit.message) ? pinSha : null,
        pinBranch,
        message: "Already up to date — no pin change.",
      };
    }
    return {
      ok: true,
      state: "building",
      previousSha: runningSha,
      targetSha,
      promotionSha: pinSha,
      pinBranch,
      message:
        "A promotion to this target is already in progress. No new pin write was made.",
    };
  }
  return null;
}

/**
 * Confirm the pin ref after PATCH. GitHub has no compare-and-swap
 * parameter; a lost HTTP response must not be reported as failure when
 * the write actually landed, and a timeout must not be reported as
 * success when the ref did not move.
 */
export async function applyPinUpdate(
  github: GitHubPort,
  branch: string,
  newSha: string,
  expectedCurrentSha: string,
): Promise<{ ok: true } | { ok: false; reason: string; message: string }> {
  let patchError: string | null = null;
  try {
    await github.updateRef(branch, newSha, expectedCurrentSha);
  } catch (err) {
    patchError = err instanceof Error ? err.message : "Pin update failed.";
  }

  let actual: string | null = null;
  try {
    actual = await github.getRef(branch);
  } catch {
    return {
      ok: false,
      reason: "pin-update-ambiguous",
      message: patchError
        ? `Pin update response was ambiguous (${patchError}) and the ref could not be re-read. Check the pin branch before retrying.`
        : "Pin update response was ambiguous and the ref could not be re-read. Check the pin branch before retrying.",
    };
  }

  if (actual === newSha) {
    return { ok: true };
  }
  if (patchError) {
    return {
      ok: false,
      reason: "pin-update-failed",
      message: `Failed to advance ${branch}: ${patchError}`,
    };
  }
  return {
    ok: false,
    reason: "pin-update-mismatch",
    message: `Pin branch ${branch} is ${shortSha(actual) ?? "(missing)"} after the update, expected ${shortSha(newSha)}.`,
  };
}
