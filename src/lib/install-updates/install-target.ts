/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import installDatabaseMap from "../../../config/install-database-map.json";
import type { StatusEnv } from "@/lib/status";
import {
  GITHUB_INSTALL_PROMOTE_TOKEN_ENV,
  GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV,
  GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV,
  DEFAULT_INSTALL_REPO,
  NOT_PRODUCTION_REASON,
  PROJECT_MISMATCH_REASON,
  REF_MISMATCH_REASON,
} from "./constants";
import type {
  InstallMapInstall,
  InstallMap,
  InstallIdentity,
  PromoteBotIdentity,
  ProductionTargetCheck,
} from "./types";

// Resolve which install this process is, and whether that process may promote.

export function loadInstallMap(map?: InstallMap): InstallMap {
  if (map) return map;
  return installDatabaseMap as unknown as InstallMap;
}

export function resolveThisInstall(
  env: StatusEnv = process.env,
  map: InstallMap = loadInstallMap(),
): InstallIdentity | null {
  const installs = map.installs ?? {};
  const explicit =
    env.CONFERENCEOS_INSTALL?.trim() || env.INSTALL_SLUG?.trim() || "";
  if (explicit) {
    if (installs[explicit]) return identityFrom(explicit, installs[explicit]);
    for (const [key, cfg] of Object.entries(installs)) {
      if (cfg.slug === explicit || cfg.vercelProject === explicit) {
        return identityFrom(key, cfg);
      }
    }
  }

  const gitRef = env.VERCEL_GIT_COMMIT_REF?.trim();
  if (gitRef) {
    for (const [key, cfg] of Object.entries(installs)) {
      if (cfg.pinBranch && cfg.pinBranch === gitRef) {
        return identityFrom(key, cfg);
      }
    }
  }

  const projectName = env.VERCEL_PROJECT_NAME?.trim();
  if (projectName) {
    for (const [key, cfg] of Object.entries(installs)) {
      if (cfg.vercelProject === projectName) {
        return identityFrom(key, cfg);
      }
    }
  }

  return null;
}

function identityFrom(key: string, cfg: InstallMapInstall): InstallIdentity {
  return {
    installKey: key,
    slug: cfg.slug ?? key,
    vercelProject: cfg.vercelProject ?? key,
    pinBranch: cfg.pinBranch ?? null,
  };
}

/**
 * Dedicated GitHub App installation token only. Ambient `GITHUB_TOKEN`
 * (which may be a human PAT, including the owner's) is never used for
 * pin reads or writes.
 */
export function githubTokenFromEnv(env: StatusEnv = process.env): string | null {
  const dedicated = env[GITHUB_INSTALL_PROMOTE_TOKEN_ENV]?.trim();
  return dedicated || null;
}

/**
 * Promotion commits must be authored AND committed as a GitHub App bot,
 * matching the fleet `cos-agent-lanes[bot]` pattern. A missing identity
 * or a human-looking identity fails closed.
 */
export function promoteCommitIdentityFromEnv(
  env: StatusEnv = process.env,
): PromoteBotIdentity | { error: string } {
  const name = env[GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV]?.trim() ?? "";
  const email = env[GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV]?.trim() ?? "";
  if (!name || !email) {
    return {
      error: `${GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV} and ${GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV} must be set to a dedicated GitHub App bot (name + noreply email). Refusing to inherit an ambient identity.`,
    };
  }
  if (!name.endsWith("[bot]")) {
    return {
      error: `Promote commit identity "${name}" is not a GitHub App bot ([bot] suffix required). Refusing to attribute a production pin write to a human.`,
    };
  }
  if (!email.endsWith("@users.noreply.github.com")) {
    return {
      error: `Promote commit email must be a GitHub noreply address, not "${email}".`,
    };
  }
  if (/mrhinkle/i.test(name) || /mrhinkle/i.test(email)) {
    return {
      error: "Promote commit identity must not resolve to the owner account.",
    };
  }
  return { name, email };
}

/**
 * Fail closed unless this process is the intended Production install:
 * VERCEL_ENV=production, project name matches the install-map entry
 * exactly, and the git ref currently serving matches that entry's pin
 * branch. A Preview of the same Vercel project must never write the pin.
 */
export function assertProductionInstallTarget(
  env: StatusEnv,
  identity: InstallIdentity,
): ProductionTargetCheck {
  const vercelEnv = env.VERCEL_ENV?.trim() ?? "";
  if (vercelEnv !== "production") {
    return {
      ok: false,
      reason: NOT_PRODUCTION_REASON,
      message: `Refusing to promote: this deployment is VERCEL_ENV=${vercelEnv || "(unset)"}, not production. One-button Update only runs on the install's Production deployment.`,
    };
  }
  const projectName = env.VERCEL_PROJECT_NAME?.trim() ?? "";
  if (!projectName || projectName !== identity.vercelProject) {
    return {
      ok: false,
      reason: PROJECT_MISMATCH_REASON,
      message: `Refusing to promote: VERCEL_PROJECT_NAME=${projectName || "(unset)"} does not match this install's configured project "${identity.vercelProject}".`,
    };
  }
  const gitRef = env.VERCEL_GIT_COMMIT_REF?.trim() ?? "";
  if (!gitRef || gitRef !== identity.pinBranch) {
    return {
      ok: false,
      reason: REF_MISMATCH_REASON,
      message: `Refusing to promote: VERCEL_GIT_COMMIT_REF=${gitRef || "(unset)"} does not match this install's pin branch "${identity.pinBranch}".`,
    };
  }
  return { ok: true };
}

export function githubRepoFromEnv(env: StatusEnv = process.env): {
  owner: string;
  repo: string;
} {
  const raw = env.GITHUB_INSTALL_REPO?.trim() || DEFAULT_INSTALL_REPO;
  const [owner, repo] = raw.split("/");
  return { owner: owner || "The-AIE", repo: repo || "conference-os" };
}

export function isGitHubConfigured(env: StatusEnv = process.env): boolean {
  return Boolean(githubTokenFromEnv(env));
}

export function isVercelConfigured(env: StatusEnv = process.env): boolean {
  return Boolean(env.VERCEL_TOKEN?.trim());
}
