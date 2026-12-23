/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { resolveDeploymentSnapshot } from "@/lib/status";
import {
  GITHUB_INSTALL_PROMOTE_TOKEN_ENV,
  BLESSED_RELEASE_REF,
  DEPLOY_STATUS_UNKNOWN_AFTER_MS,
  SCHEMA_CHANGE_BLOCKED_REASON,
  SCHEMA_CHANGE_BLOCKED_MESSAGE,
  COMPARE_INCOMPLETE_REASON,
  STILL_SERVING,
} from "./constants";
import type {
  InstallUpdateState,
  ChangelogEntry,
  InstallUpdateStatus,
  InstallUpdateDeps,
} from "./types";
import {
  isCustomerPinBranch,
  shortSha,
  formatSkewAge,
  isPromoteMarkerMessage,
  blessedEquivalentSha,
  sameCode,
} from "./format";
import {
  loadInstallMap,
  resolveThisInstall,
  assertProductionInstallTarget,
  isGitHubConfigured,
  isVercelConfigured,
} from "./install-target";
import {
  evaluateFreezeIssues,
  evaluateMigrationDeltaGate,
} from "./gates";
import { createGithubPort } from "./github-port";
import { createVercelPort } from "./vercel-port";

// Read-only Updates panel status for this install.

const CHANGELOG_LIMIT = 20;

function emptyStatus(partial: Partial<InstallUpdateStatus>): InstallUpdateStatus {
  return {
    state: "misconfigured",
    installKey: null,
    installSlug: null,
    pinBranch: null,
    vercelProject: null,
    running: { sha: null, shortSha: null, date: null, ref: null },
    available: {
      sha: null,
      shortSha: null,
      date: null,
      ref: BLESSED_RELEASE_REF,
    },
    skew: { behindByCommits: null, ageMs: null, ageLabel: null },
    deploy: {
      uid: null,
      state: null,
      url: null,
      createdAt: null,
      sha: null,
    },
    changelog: [],
    canPromote: false,
    promoteBlockedReason: null,
    schemaChangeBlocked: false,
    statusUnknown: false,
    failureMessage: null,
    config: { githubConfigured: false, vercelConfigured: false },
    ...partial,
  };
}

export async function getInstallUpdateStatus(
  deps: InstallUpdateDeps = {},
): Promise<InstallUpdateStatus> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const map = loadInstallMap(deps.installMap);
  const identity = resolveThisInstall(env, map);
  const snapshot = resolveDeploymentSnapshot(env);
  const githubConfigured = Boolean(deps.github) || isGitHubConfigured(env);
  const vercelConfigured = Boolean(deps.vercel) || isVercelConfigured(env);

  const runningSha = snapshot.commitSha;
  const runningBase = {
    sha: runningSha,
    shortSha: snapshot.version ?? shortSha(runningSha),
    date: null as string | null,
    ref: snapshot.gitRef,
  };

  if (!identity) {
    return emptyStatus({
      state: "misconfigured",
      running: runningBase,
      canPromote: false,
      promoteBlockedReason:
        "This deployment is not a recognized pinned customer install. The Updates panel only promotes `<install>/release` pin branches.",
      config: { githubConfigured, vercelConfigured },
    });
  }

  if (!identity.pinBranch) {
    return emptyStatus({
      state: "not_pinned",
      installKey: identity.installKey,
      installSlug: identity.slug,
      pinBranch: null,
      vercelProject: identity.vercelProject,
      running: runningBase,
      canPromote: false,
      promoteBlockedReason:
        "This install is not pin-promoted (continuous deploy). One-button Update applies only to customer pin branches.",
      config: { githubConfigured, vercelConfigured },
    });
  }

  if (!isCustomerPinBranch(identity.pinBranch)) {
    return emptyStatus({
      state: "canonical",
      installKey: identity.installKey,
      installSlug: identity.slug,
      pinBranch: identity.pinBranch,
      vercelProject: identity.vercelProject,
      running: runningBase,
      canPromote: false,
      promoteBlockedReason:
        "This is the canonical `release` pointer, not a customer pin. Promote it via docs/RELEASING.md — the Updates panel will not move `release` or `main`.",
      config: { githubConfigured, vercelConfigured },
    });
  }

  const github =
    deps.github === undefined
      ? githubConfigured
        ? createGithubPort(env)
        : null
      : deps.github;

  if (!github) {
    return emptyStatus({
      state: "misconfigured",
      installKey: identity.installKey,
      installSlug: identity.slug,
      pinBranch: identity.pinBranch,
      vercelProject: identity.vercelProject,
      running: runningBase,
      canPromote: false,
      promoteBlockedReason: `${GITHUB_INSTALL_PROMOTE_TOKEN_ENV} is not configured, so this panel cannot read the blessed release or apply an update.`,
      config: { githubConfigured: false, vercelConfigured },
    });
  }

  const [pinSha, releaseSha, freezeIssues] = await Promise.all([
    github.getRef(identity.pinBranch),
    github.getRef(BLESSED_RELEASE_REF),
    github.listFreezeIssues(),
  ]);

  const [runningCommit, releaseCommit, pinCommit] = await Promise.all([
    runningSha ? github.getCommit(runningSha) : Promise.resolve(null),
    releaseSha ? github.getCommit(releaseSha) : Promise.resolve(null),
    pinSha ? github.getCommit(pinSha) : Promise.resolve(null),
  ]);

  const running = {
    sha: runningSha,
    shortSha: shortSha(runningSha) ?? snapshot.version,
    date: runningCommit?.date ?? null,
    ref: snapshot.gitRef,
  };
  const available = {
    sha: releaseSha,
    shortSha: shortSha(releaseSha),
    date: releaseCommit?.date ?? null,
    ref: BLESSED_RELEASE_REF as typeof BLESSED_RELEASE_REF,
  };

  const freeze = evaluateFreezeIssues(freezeIssues);

  const vercel =
    deps.vercel === undefined
      ? vercelConfigured
        ? createVercelPort(env)
        : null
      : deps.vercel;
  const deployments = vercel
    ? await vercel.listProductionDeployments(identity.vercelProject)
    : [];
  const latestDeploy = deployments[0] ?? {
    uid: null,
    state: null,
    url: null,
    createdAt: null,
    sha: null,
  };

  const upToDate = sameCode(runningCommit, releaseCommit);
  const equivRunning = blessedEquivalentSha(runningCommit, runningSha);
  const compareBase = equivRunning ?? pinSha ?? runningSha;
  let changelog: ChangelogEntry[] = [];
  let behindBy: number | null = null;
  if (!upToDate && compareBase && releaseSha && compareBase !== releaseSha) {
    const cmp = await github.compare(compareBase, releaseSha);
    if (cmp) {
      behindBy = cmp.aheadBy;
      changelog = cmp.commits
        .filter((c) => !isPromoteMarkerMessage(c.message))
        .slice(-CHANGELOG_LIMIT)
        .reverse();
    }
  }

  let ageMs: number | null = null;
  if (!upToDate && running.date && available.date) {
    const a = Date.parse(available.date);
    const r = Date.parse(running.date);
    if (Number.isFinite(a) && Number.isFinite(r)) ageMs = Math.max(0, a - r);
  } else if (!upToDate && running.date) {
    const r = Date.parse(running.date);
    if (Number.isFinite(r)) ageMs = Math.max(0, now().getTime() - r);
  }

  const pinMatchesRunning = sameCode(pinCommit, runningCommit);
  const deployForPin = deployments.find(
    (d) => d.sha && (d.sha === pinSha || shortSha(d.sha) === shortSha(pinSha)),
  );

  let state: InstallUpdateState = upToDate ? "up_to_date" : "update_available";
  let failureMessage: string | null = null;
  let statusUnknown = false;

  // Pin SHA moved ahead of the process still serving this request: either
  // a deploy is in flight, or it failed and Vercel left the old alias up.
  // Matching is by the pin commit (the marker), not an older Production deploy.
  if (!upToDate && pinSha && !pinMatchesRunning) {
    const deployState = deployForPin?.state ?? null;
    if (deployState === "ERROR" || deployState === "CANCELED") {
      state = "failed";
      failureMessage = `The update did not go live (${deployState}). ${STILL_SERVING}`;
    } else {
      state = "building";
      const pinAgeMs = pinCommit?.date
        ? Math.max(0, now().getTime() - Date.parse(pinCommit.date))
        : null;
      const noVercelSignal =
        !vercelConfigured || deployState == null || deployState === "UNKNOWN";
      if (
        noVercelSignal &&
        pinAgeMs != null &&
        Number.isFinite(pinAgeMs) &&
        pinAgeMs >= DEPLOY_STATUS_UNKNOWN_AFTER_MS
      ) {
        statusUnknown = true;
        failureMessage =
          "Status unknown — this panel cannot confirm the Production deploy. Check Vercel directly.";
      }
    }
  }

  if (upToDate) {
    state = "up_to_date";
    failureMessage = null;
    statusUnknown = false;
  }

  const productionTarget = assertProductionInstallTarget(env, identity);

  let schemaChangeBlocked = false;
  let schemaBlockMessage: string | null = null;
  if (state === "update_available" && compareBase && releaseSha) {
    const gate = await evaluateMigrationDeltaGate(github, compareBase, releaseSha);
    if (!gate.ok) {
      if (gate.reason === SCHEMA_CHANGE_BLOCKED_REASON) {
        schemaChangeBlocked = true;
        schemaBlockMessage = SCHEMA_CHANGE_BLOCKED_MESSAGE;
      } else if (gate.reason === COMPARE_INCOMPLETE_REASON) {
        schemaBlockMessage = gate.message;
      } else {
        schemaBlockMessage = gate.message;
      }
    }
  }

  let promoteBlockedReason: string | null = null;
  if (state === "building") {
    promoteBlockedReason = statusUnknown
      ? "Status unknown — check Vercel directly. The previous version keeps serving until a Production deploy is READY."
      : "An update is already in progress.";
  } else if (state === "up_to_date") {
    promoteBlockedReason = "This install is already on the blessed release.";
  } else if (!productionTarget.ok) {
    promoteBlockedReason = productionTarget.message;
  } else if (freeze.active && !freeze.overridden) {
    promoteBlockedReason = freeze.message;
  } else if (!releaseSha) {
    promoteBlockedReason = "Could not resolve the blessed `release` tip.";
  } else if (schemaBlockMessage) {
    promoteBlockedReason = schemaBlockMessage;
  }

  const canPromote =
    state === "update_available" &&
    !promoteBlockedReason &&
    Boolean(releaseSha) &&
    productionTarget.ok &&
    !schemaChangeBlocked;

  return {
    state,
    installKey: identity.installKey,
    installSlug: identity.slug,
    pinBranch: identity.pinBranch,
    vercelProject: identity.vercelProject,
    running,
    available,
    skew: {
      behindByCommits: upToDate ? 0 : behindBy,
      ageMs,
      ageLabel: ageMs != null ? formatSkewAge(ageMs) : null,
    },
    deploy: deployForPin ?? latestDeploy,
    changelog,
    canPromote,
    promoteBlockedReason,
    schemaChangeBlocked,
    statusUnknown,
    failureMessage,
    config: { githubConfigured, vercelConfigured },
  };
}
