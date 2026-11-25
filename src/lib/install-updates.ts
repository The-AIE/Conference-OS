/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Pinned-install Updates panel core (#1096).
 *
 * Status + promote share the existing fail-safe model from
 * docs/runbooks/pinned-install-promotion.md:
 *
 *   - Promotion is advancing `<install>/release` to a blessed `origin/release`
 *     ancestor that is a *strict forward* of what this Production install is
 *     currently serving (marker commit + confirmed pin write).
 *   - Vercel only swaps the Production alias on READY; a failed build leaves
 *     the previous version serving.
 *   - The one-button path refuses ANY migration delta. `scripts/build.mjs`
 *     deliberately does not `prisma migrate deploy` against an install's
 *     production database, so a schema-changing pin would ship code that
 *     expects an unapplied column. Schema-changing releases stay manual.
 *
 * In-progress / failed is recovered from GitHub pin refs + Vercel
 * deployments, so navigating away and back is accurate. Concurrent
 * promotes are serialized with a short-lived DB lease.
 */

import { resolveDeploymentSnapshot, type StatusEnv } from "@/lib/status";
import {
  log,
  GITHUB_INSTALL_PROMOTE_TOKEN_ENV,
  BLESSED_RELEASE_REF,
  STILL_SERVING,
  FLOATING_TARGET_REFS,
} from "./install-updates/constants";
import type {
  PromoteFail,
  PromoteResult,
  PromoteActor,
  InstallIdentity,
  InstallUpdateDeps,
  PromoteInput,
} from "./install-updates/types";
import {
  isCustomerPinBranch,
  shortSha,
  blessedEquivalentSha,
} from "./install-updates/format";
import {
  loadInstallMap,
  resolveThisInstall,
  promoteCommitIdentityFromEnv,
  assertProductionInstallTarget,
  isGitHubConfigured,
} from "./install-updates/install-target";
import {
  evaluateFreezeIssues,
  isBlessedReleaseAncestor,
  isStrictForwardPromotion,
  evaluateMigrationDeltaGate,
} from "./install-updates/gates";
import { createGithubPort } from "./install-updates/github-port";
import { defaultPromoteLock } from "./install-updates/lock";
import { recordPromoteAudit } from "./install-updates/audit";
import {
  existingPromotionOutcome,
  applyPinUpdate,
} from "./install-updates/promote-outcome";

// Shared literals and the logger. Nothing here reads a port or decides a promotion.
export {
  GITHUB_INSTALL_PROMOTE_TOKEN_ENV,
  GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV,
  GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV,
  DEFAULT_INSTALL_REPO,
  BLESSED_RELEASE_REF,
  FREEZE_LABEL,
  GITHUB_COMPARE_FILES_CAP,
  GITHUB_COMPARE_COMMITS_CAP,
  PROMOTE_LOCK_SCOPE,
  PROMOTE_LOCK_TTL_MS,
  PROMOTE_LOCK_COMMITTING_SUFFIX,
  DEPLOY_STATUS_UNKNOWN_AFTER_MS,
  SCHEMA_CHANGE_BLOCKED_REASON,
  SCHEMA_CHANGE_BLOCKED_MESSAGE,
  COMPARE_INCOMPLETE_REASON,
  NOT_PRODUCTION_REASON,
  PROJECT_MISMATCH_REASON,
  REF_MISMATCH_REASON,
  NOT_FORWARD_REASON,
  CUSTOMER_PIN_BRANCH_PATTERN,
  FLOATING_TARGET_REFS,
} from "./install-updates/constants";
// Public types for status, promotion, the GitHub and Vercel ports, and the install map.
export type {
  InstallUpdateState,
  ChangelogEntry,
  DeploySnapshot,
  InstallUpdateStatus,
  PromoteOk,
  PromoteFail,
  PromoteResult,
  PromoteActor,
  PromoteAuditEntry,
  PromoteAuditPort,
  PromoteLockPort,
  MigrationFileIndex,
  GitHubCommit,
  GitHubCompare,
  GitHubPort,
  VercelPort,
  SchemaInspectResult,
  InstallMapInstall,
  InstallMap,
  InstallIdentity,
  InstallUpdateDeps,
  PromoteBotIdentity,
  ProductionTargetCheck,
  PromoteInput,
  MigrationDeltaGate,
} from "./install-updates/types";
// Pure sha, message, skew, and same-code helpers.
export {
  isCustomerPinBranch,
  shortSha,
  formatSkewAge,
  plainCommitMessage,
  isPromoteMarkerMessage,
  blessedEquivalentSha,
} from "./install-updates/format";
// Resolve which install this process is, and whether that process may promote.
export {
  loadInstallMap,
  resolveThisInstall,
  githubTokenFromEnv,
  promoteCommitIdentityFromEnv,
  assertProductionInstallTarget,
  githubRepoFromEnv,
  isGitHubConfigured,
  isVercelConfigured,
} from "./install-updates/install-target";
// Fail-closed freeze, migration-delta, blessed-ancestor, and strict-forward answers.
export {
  inspectPromotionSql,
  evaluateFreezeIssues,
  isBlessedReleaseAncestor,
  isStrictForwardPromotion,
  evaluateMigrationDeltaGate,
} from "./install-updates/gates";
// GitHub REST adapter that reads refs and writes the pin.
export { createGithubPort } from "./install-updates/github-port";
// Vercel production-deployment snapshot adapter.
export { createVercelPort } from "./install-updates/vercel-port";
// Memory and Prisma leases that serialize one promote at a time.
export { createMemoryPromoteLock } from "./install-updates/lock";
// Memory and Prisma record of a promote attempt.
export { createMemoryPromoteAudit } from "./install-updates/audit";
// Detect an in-flight or finished promotion and confirm the pin after PATCH.
export {
  existingPromotionOutcome,
  applyPinUpdate,
} from "./install-updates/promote-outcome";
// Read-only Updates panel status for this install.
export { getInstallUpdateStatus } from "./install-updates/status";

/**
 * Advance this install's pin branch to a blessed release ancestor.
 *
 * Fail-closed: not-this-Production-install, floating refs, non-customer
 * pin branches, freeze (no MCP/self-serve override), non-blessed targets,
 * non-forward targets, incomplete compare, and ANY migration delta never
 * write. A refused/failed result never implies the live alias moved —
 * Vercel still serves the previous READY deployment.
 */
export async function promoteInstall(
  input: PromoteInput,
  deps: InstallUpdateDeps = {},
): Promise<PromoteResult> {
  const env = deps.env ?? process.env;
  const map = loadInstallMap(deps.installMap);
  const identity = resolveThisInstall(env, map);
  const snapshot = resolveDeploymentSnapshot(env);
  const stillServingSha = snapshot.commitSha;
  const actor: PromoteActor = input.actor ?? {
    actorType: "SYSTEM",
    actorId: "unknown",
  };

  const refuse = (reason: string, message?: string): PromoteFail => ({
    ok: false,
    state: "refused",
    reason,
    message: message ?? reason,
    stillServingSha,
    stillServingMessage: STILL_SERVING,
  });

  const fail = (reason: string, message?: string): PromoteFail => ({
    ok: false,
    state: "failed",
    reason,
    message: message ?? reason,
    stillServingSha,
    stillServingMessage: STILL_SERVING,
  });

  let result: PromoteResult;
  try {
    result = await promoteInstallInner(input, deps, {
      env,
      identity,
      snapshot,
      stillServingSha,
      actor,
      refuse,
      fail,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Promote failed.";
    result = fail("promote-error", message);
  }

  await recordPromoteAudit(deps.audit, {
    actor,
    identity,
    input,
    result,
    previousSha: stillServingSha,
  });
  return result;
}

async function promoteInstallInner(
  input: PromoteInput,
  deps: InstallUpdateDeps,
  ctx: {
    env: StatusEnv;
    identity: InstallIdentity | null;
    snapshot: ReturnType<typeof resolveDeploymentSnapshot>;
    stillServingSha: string | null;
    actor: PromoteActor;
    refuse: (reason: string, message?: string) => PromoteFail;
    fail: (reason: string, message?: string) => PromoteFail;
  },
): Promise<PromoteResult> {
  const { env, identity, snapshot, actor, refuse, fail } = ctx;

  if (!identity) {
    return refuse(
      "not-a-pinned-install",
      "This deployment is not a recognized pinned customer install.",
    );
  }
  const pinBranch = identity.pinBranch;
  if (!isCustomerPinBranch(pinBranch)) {
    return refuse(
      "non-customer-pin",
      pinBranch
        ? "Refusing to move a non-customer pin (`release` / `main` are not one-button Update targets)."
        : "This install has no pin branch.",
    );
  }

  const productionTarget = assertProductionInstallTarget(env, identity);
  if (!productionTarget.ok) {
    return refuse(productionTarget.reason, productionTarget.message);
  }

  const github =
    deps.github === undefined
      ? isGitHubConfigured(env)
        ? createGithubPort(env)
        : null
      : deps.github;
  if (!github) {
    return refuse(
      "github-not-configured",
      `${GITHUB_INSTALL_PROMOTE_TOKEN_ENV} is not configured; cannot read or advance the pin branch.`,
    );
  }

  const rawTarget = input.target?.trim() || null;
  if (rawTarget && (FLOATING_TARGET_REFS.has(rawTarget) || /^origin\/(main|master)$/.test(rawTarget))) {
    return refuse(
      "floating-ref",
      `targetVersion must be an exact tag or SHA — refusing floating ref "${rawTarget}"`,
    );
  }
  if (rawTarget && /^[\^~>=]/.test(rawTarget)) {
    return refuse(
      "range-ref",
      `targetVersion must be exact, not a range (${rawTarget})`,
    );
  }

  // Freeze override is intentionally not accepted here. MCP used to take a
  // caller-supplied `authorizer` string as if it were approval; that is
  // not authorization. HOTFIX-now during a live-event freeze is the
  // operator git runbook, not this one-button path.
  const freezeIssues = await github.listFreezeIssues();
  const freeze = evaluateFreezeIssues(freezeIssues);
  if (freeze.active) {
    return refuse("freeze-active", freeze.message);
  }

  const releaseSha = await github.getRef(BLESSED_RELEASE_REF);
  if (!releaseSha) {
    return refuse(
      "release-unresolved",
      "Could not resolve origin/release (blessed promotion branch).",
    );
  }

  let targetSha = releaseSha;
  if (rawTarget && rawTarget !== BLESSED_RELEASE_REF && rawTarget !== `origin/${BLESSED_RELEASE_REF}`) {
    const resolved = await github.getCommit(rawTarget);
    if (!resolved) {
      return refuse(
        "target-unresolved",
        `Could not resolve target "${rawTarget}" to a commit.`,
      );
    }
    targetSha = resolved.sha;
  }

  const ancestorOk = await isBlessedReleaseAncestor(targetSha, releaseSha, github);
  if (!ancestorOk) {
    return refuse(
      "not-blessed",
      "Update targets only blessed release ancestors. That commit is not on `release`; the previous version is still serving.",
    );
  }

  const runningSha = snapshot.commitSha;
  const [targetCommit, runningCommit] = await Promise.all([
    github.getCommit(targetSha),
    runningSha ? github.getCommit(runningSha) : Promise.resolve(null),
  ]);
  if (!targetCommit) {
    return refuse("target-unresolved", "Could not load the target commit.");
  }

  const already = await existingPromotionOutcome({
    github,
    pinBranch,
    targetSha,
    runningSha,
    runningCommit,
    targetCommit,
  });
  if (already) return already;

  const currentPinSha = await github.getRef(pinBranch);
  // The forward-check base must be the ACTUAL serving commit's identity,
  // never the pin (which this write is about to move). Falling back to
  // currentPinSha here would let strict-forward prove pin -> target instead
  // of serving -> target, defeating the downgrade guard whenever runningSha
  // is unavailable. isStrictForwardPromotion already fails closed on a null
  // base, so a missing serving identity correctly refuses below.
  const deltaBase = blessedEquivalentSha(runningCommit, runningSha);

  const forward = await isStrictForwardPromotion(deltaBase, targetSha, github);
  if (!forward.ok) {
    return refuse(forward.reason, forward.message);
  }

  if (deltaBase) {
    const gate = await evaluateMigrationDeltaGate(github, deltaBase, targetSha);
    if (!gate.ok) {
      return refuse(gate.reason, gate.message);
    }
  }

  if (!input.confirm) {
    return {
      ok: true,
      state: "planned",
      previousSha: runningSha,
      targetSha,
      promotionSha: null,
      pinBranch,
      message:
        "Dry-run plan OK. Pass confirm=true (or use the Updates button) to advance the pin. No deploy was triggered.",
    };
  }

  if (!input.actor?.actorId) {
    return refuse(
      "actor-required",
      "A verified actor is required to write the pin. MCP supplies the API key; the UI supplies the signed-in admin.",
    );
  }

  const bot = promoteCommitIdentityFromEnv(env);
  if ("error" in bot) {
    return refuse("promote-bot-unconfigured", bot.error);
  }

  if (!currentPinSha) {
    return refuse(
      "pin-missing",
      `Pin branch ${pinBranch} is missing on origin — refusing to recreate it from the app. Restore the branch per the runbook.`,
    );
  }

  const lock = deps.lock ?? (await defaultPromoteLock());
  const holder = `${actor.actorType}:${actor.actorId}:${targetSha.slice(0, 12)}`;
  const acquired = await lock.acquire(identity.installKey, holder);
  if (!acquired.ok) {
    const inflight = await existingPromotionOutcome({
      github,
      pinBranch,
      targetSha,
      runningSha,
      runningCommit,
      targetCommit,
    });
    if (inflight) return inflight;
    return refuse(
      "promote-in-progress",
      "A promotion is already in progress for this install. Retry shortly; the previous version is still serving until READY.",
    );
  }

  // Set true only once applyPinUpdate has actually been called and did not
  // confirm success -- see the `finally` block and the comment at that
  // call site for why this must suppress release().
  let patchOutcomeUncertain = false;
  try {
    const raced = await existingPromotionOutcome({
      github,
      pinBranch,
      targetSha,
      runningSha,
      runningCommit,
      targetCommit,
    });
    if (raced) return raced;

    const pinNow = await github.getRef(pinBranch);
    if (!pinNow) {
      return refuse(
        "pin-missing",
        `Pin branch ${pinBranch} is missing on origin — refusing to recreate it from the app. Restore the branch per the runbook.`,
      );
    }

    // Re-validate forward-ness and freeze status against CURRENT state,
    // now that the lock is held. The earlier checks ran against a snapshot
    // taken before lock acquisition (and before any GitHub round trips in
    // between) -- a different promotion (or a same-target retry that
    // reclaimed a stale lease) can have moved the pin forward, or a freeze
    // can have opened, in that window. Without this re-check, a target
    // that was forward of the OLD serving commit can be a downgrade
    // relative to the pin that is about to become current, and a freeze
    // opened mid-flight would never be observed.
    const pinNowCommit = await github.getCommit(pinNow);
    const pinNowBlessed = pinNowCommit
      ? blessedEquivalentSha(pinNowCommit, pinNow)
      : pinNow;
    const freshForward = await isStrictForwardPromotion(
      pinNowBlessed,
      targetSha,
      github,
    );
    if (!freshForward.ok) {
      return refuse(freshForward.reason, freshForward.message);
    }
    const freezeIssuesNow = await github.listFreezeIssues();
    const freezeNow = evaluateFreezeIssues(freezeIssuesNow);
    if (freezeNow.active) {
      return refuse("freeze-active", freezeNow.message);
    }

    const signedOff = `Signed-off-by: ${bot.name} <${bot.email}>`;
    // The marker commit is harmless while unreferenced -- creating it here,
    // before the final ownership/freeze re-check, does not move the pin.
    const marker = await github.createCommit({
      message:
        `chore(${identity.slug}): promote ${identity.vercelProject} to release ${shortSha(targetSha)}\n\n` +
        `Pinned-install promotion (#1096). Parent is the blessed release ancestor.\n` +
        `Actor: ${actor.actorType} ${actor.actorId}\n` +
        `Vercel only swaps the Production alias on READY; a failed build leaves the previous version serving.\n\n` +
        `${signedOff}\n`,
      tree: targetCommit.treeSha,
      parents: [targetSha],
      author: bot,
      committer: bot,
    });

    // Immediately before the irreversible ref write: confirm the lease is
    // STILL ours right now. The fence (above) only stops a stale caller's
    // release() from clobbering a later acquisition -- it does not stop
    // the stale caller ITSELF from reaching this point and writing anyway
    // after stalling past the TTL through the round trips above. Re-check
    // freeze one more time too, narrowing that window to be immediately
    // against the mutating write rather than several round trips earlier.
    const stillHeld = await lock.renew(identity.installKey, holder, acquired.fence);
    if (!stillHeld.ok) {
      return refuse(
        "promote-lease-lost",
        "Lost the promotion lease before writing (a later attempt may have taken over). No pin change was made; retry.",
      );
    }
    const freezeIssuesFinal = await github.listFreezeIssues();
    const freezeFinal = evaluateFreezeIssues(freezeIssuesFinal);
    if (freezeFinal.active) {
      return refuse("freeze-active", freezeFinal.message);
    }

    const applied = await applyPinUpdate(github, pinBranch, marker.sha, pinNow);
    if (!applied.ok) {
      // Once applyPinUpdate has been called, the PATCH MAY have reached
      // GitHub even though this result is not a confirmed success -- a
      // client-side network error does not prove the server never
      // processed it (the connection can drop while GitHub keeps applying
      // the write). Releasing here anyway would let a reclaiming caller
      // write a newer promotion, which our own already-submitted, still-
      // possibly-in-flight PATCH could then silently overwrite once it
      // finally lands -- reopening the exact race the COMMITTING state
      // exists to close. So this path deliberately does NOT release: the
      // claim stays COMMITTING until an operator confirms via the runbook
      // whether the write actually landed and clears it by hand. This is
      // conservative by design -- some of these failures (e.g. a
      // definitively rejected PATCH, confirmed by a clean GitHub error
      // response) are provably safe to release immediately, but treating
      // every failure reason the same keeps this simple and cannot
      // silently reopen the race by misclassifying an ambiguous one.
      patchOutcomeUncertain = true;
      log.warn(
        "promote pin update did not confirm success; leaving lease COMMITTING for manual reconciliation (see runbook)",
        {
          installKey: identity.installKey,
          reason: applied.reason,
          message: applied.message,
        },
      );
      return fail(applied.reason, applied.message);
    }

    return {
      ok: true,
      state: "building",
      previousSha: runningSha,
      targetSha,
      promotionSha: marker.sha,
      pinBranch,
      message:
        "Update started. Vercel is building the new version. This install keeps serving the previous version until the Production deploy is READY.",
    };
  } finally {
    if (patchOutcomeUncertain) {
      // Deliberately not released -- see the comment above. Committing
      // claims do not expire by TTL, so surface this loudly: without an
      // operator noticing, this install cannot promote again.
      log.warn(
        "promote lease left COMMITTING (not released) after an unconfirmed pin-update outcome -- manual reconciliation required, see docs/runbooks/pinned-install-promotion.md",
        { installKey: identity.installKey, holder },
      );
    } else {
      try {
        await lock.release(identity.installKey, holder, acquired.fence);
      } catch (error) {
        // A failed release also leaves the lease COMMITTING (or CLAIMED)
        // until an operator clears it -- log it for the same reason.
        log.warn(
          "promote lease release() failed -- manual reconciliation may be required, see docs/runbooks/pinned-install-promotion.md",
          { installKey: identity.installKey, holder, error },
        );
      }
    }
  }
}
