/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

import type { Prisma } from "@prisma/client";
import installDatabaseMap from "../../config/install-database-map.json";
import {
  inspectMigrationSql,
  inspectSchemaDiff,
} from "../../scripts/schema-diff-guard.mjs";
import { randomUUID } from "node:crypto";
import { resolveDeploymentSnapshot, type StatusEnv } from "@/lib/status";
import { createLogger } from "@/lib/logger";

const log = createLogger("install-updates");

export const GITHUB_INSTALL_PROMOTE_TOKEN_ENV = "GITHUB_INSTALL_PROMOTE_TOKEN";
export const GITHUB_INSTALL_PROMOTE_BOT_NAME_ENV =
  "GITHUB_INSTALL_PROMOTE_BOT_NAME";
export const GITHUB_INSTALL_PROMOTE_BOT_EMAIL_ENV =
  "GITHUB_INSTALL_PROMOTE_BOT_EMAIL";
export const DEFAULT_INSTALL_REPO = "The-AIE/conference-os";
export const BLESSED_RELEASE_REF = "release";
export const FREEZE_LABEL = "freeze:live-event";
/** GitHub compare-two-commits returns at most 300 files. */
export const GITHUB_COMPARE_FILES_CAP = 300;
/** GitHub compare-two-commits returns at most 250 commits. */
export const GITHUB_COMPARE_COMMITS_CAP = 250;
export const PROMOTE_LOCK_SCOPE = "install.promote.lock";
export const PROMOTE_LOCK_TTL_MS = 120_000;
/**
 * Marks a Prisma-backed lease as COMMITTING (a requestHash suffix, not a
 * schema/enum change) once renew() confirms it right before the write.
 * A COMMITTING lease is never auto-reclaimed by TTL -- see the `renew`
 * comment in defaultPromoteLock for why this is required, not optional.
 */
export const PROMOTE_LOCK_COMMITTING_SUFFIX = "#committing";
/** Without Vercel deploy visibility, stop claiming "building" forever. */
export const DEPLOY_STATUS_UNKNOWN_AFTER_MS = 15 * 60 * 1000;
export const SCHEMA_CHANGE_BLOCKED_REASON = "schema-change-blocked";
export const SCHEMA_CHANGE_BLOCKED_MESSAGE =
  "This update includes a database change and must be applied manually. The one-button Update path only applies code-only releases.";
export const COMPARE_INCOMPLETE_REASON = "compare-incomplete";
export const NOT_PRODUCTION_REASON = "not-production";
export const PROJECT_MISMATCH_REASON = "project-mismatch";
export const REF_MISMATCH_REASON = "ref-mismatch";
export const NOT_FORWARD_REASON = "not-forward";

/**
 * Customer pin branches are `<install>/release` (e.g. `ata/release`).
 * Exact `release` / `main` are the blessed / development pointers and must
 * never be force-updated by this panel.
 */
export const CUSTOMER_PIN_BRANCH_PATTERN = /^[a-z0-9-]+\/release$/;

const GITHUB_API = "https://api.github.com";
const VERCEL_API = "https://api.vercel.com";
const USER_AGENT = "conference-os-install-updates";
const CHANGELOG_LIMIT = 20;

export type InstallUpdateState =
  | "up_to_date"
  | "update_available"
  | "building"
  | "failed"
  | "not_pinned"
  | "canonical"
  | "misconfigured";

export type ChangelogEntry = {
  sha: string;
  shortSha: string;
  message: string;
  date: string | null;
  author: string | null;
};

export type DeploySnapshot = {
  uid: string | null;
  state: "READY" | "BUILDING" | "ERROR" | "QUEUED" | "CANCELED" | "UNKNOWN" | null;
  url: string | null;
  createdAt: string | null;
  sha: string | null;
};

export type InstallUpdateStatus = {
  state: InstallUpdateState;
  installKey: string | null;
  installSlug: string | null;
  pinBranch: string | null;
  vercelProject: string | null;
  running: {
    sha: string | null;
    shortSha: string | null;
    date: string | null;
    ref: string | null;
  };
  available: {
    sha: string | null;
    shortSha: string | null;
    date: string | null;
    ref: typeof BLESSED_RELEASE_REF;
  };
  skew: {
    behindByCommits: number | null;
    ageMs: number | null;
    ageLabel: string | null;
  };
  deploy: DeploySnapshot;
  changelog: ChangelogEntry[];
  canPromote: boolean;
  promoteBlockedReason: string | null;
  /** True when the available update includes a prisma/migrations delta. */
  schemaChangeBlocked: boolean;
  /**
   * Pin moved but Vercel status cannot be confirmed (no token, or the
   * deploy has been "building" longer than {@link DEPLOY_STATUS_UNKNOWN_AFTER_MS}).
   * The UI should stop polling and tell the admin to check Vercel directly.
   */
  statusUnknown: boolean;
  /** Set when a promotion did not go live; the previous version is still serving. */
  failureMessage: string | null;
  config: {
    githubConfigured: boolean;
    vercelConfigured: boolean;
  };
};

export type PromoteOk = {
  ok: true;
  state: "building" | "up_to_date" | "planned";
  previousSha: string | null;
  targetSha: string;
  promotionSha: string | null;
  pinBranch: string;
  message: string;
};

export type PromoteFail = {
  ok: false;
  state: "failed" | "refused";
  reason: string;
  message: string;
  stillServingSha: string | null;
  stillServingMessage: string;
};

export type PromoteResult = PromoteOk | PromoteFail;

export type PromoteActor = {
  actorType: "HUMAN" | "API_KEY" | "AGENT" | "SYSTEM";
  actorId: string;
};

export type PromoteAuditEntry = {
  actorType: PromoteActor["actorType"];
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  diff: Record<string, unknown>;
};

export type PromoteAuditPort = {
  record(entry: PromoteAuditEntry): Promise<void>;
};

export type PromoteLockPort = {
  /**
   * `fence` is a per-acquisition token distinct from `holder`: holder is
   * derived from actor+target and is identical across a caller's own
   * retries, so it cannot distinguish "my earlier attempt, now stale" from
   * "a different attempt that reclaimed after mine went stale." Only the
   * caller that receives a given fence may release with it.
   */
  acquire(
    installKey: string,
    holder: string,
  ): Promise<{ ok: true; fence: string } | { ok: false; holder: string | null }>;
  /**
   * The fence stops a stale caller's release() from clobbering a later
   * acquisition, but that alone does not stop the stale caller ITSELF from
   * proceeding to write: a caller that stalls past the TTL is never told
   * it lost ownership. Call this immediately before the irreversible write
   * to confirm the lease is still ours right now, not just that we once
   * acquired it. Returns ok:false if the fence no longer matches the
   * current claim (released, reclaimed by someone else, or expired and
   * reclaimed) -- the caller must refuse without writing.
   */
  renew(installKey: string, holder: string, fence: string): Promise<{ ok: boolean }>;
  release(installKey: string, holder: string, fence: string): Promise<void>;
};

export type MigrationFileIndex = {
  truncated: boolean;
  files: { path: string; sha: string }[];
};

export type GitHubCommit = {
  sha: string;
  treeSha: string;
  parentShas: string[];
  message: string;
  date: string | null;
  author: string | null;
};

export type GitHubCompare = {
  status: "ahead" | "behind" | "identical" | "diverged";
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
  truncated: boolean;
  commits: ChangelogEntry[];
  files: { filename: string; status: string }[];
};

export type GitHubPort = {
  getRef(branch: string): Promise<string | null>;
  getCommit(sha: string): Promise<GitHubCommit | null>;
  compare(base: string, head: string): Promise<GitHubCompare | null>;
  getMigrationFiles(ref: string): Promise<MigrationFileIndex | null>;
  getFileContent(path: string, ref: string): Promise<string | null>;
  listFreezeIssues(): Promise<{ number: number; title: string; url: string }[]>;
  createCommit(input: {
    message: string;
    tree: string;
    parents: string[];
    author: { name: string; email: string };
    committer: { name: string; email: string };
  }): Promise<{ sha: string }>;
  updateRef(branch: string, sha: string, expectedCurrentSha: string): Promise<void>;
};

export type VercelPort = {
  listProductionDeployments(project: string): Promise<DeploySnapshot[]>;
};

export type SchemaInspectResult = {
  safe: boolean;
  rejected: unknown[];
  approved: unknown[];
};

export type InstallMapInstall = {
  slug?: string;
  vercelProject?: string;
  pinBranch?: string | null;
};

export type InstallMap = {
  installs: Record<string, InstallMapInstall>;
};

export type InstallIdentity = {
  installKey: string;
  slug: string;
  vercelProject: string;
  pinBranch: string | null;
};

export type InstallUpdateDeps = {
  env?: StatusEnv;
  now?: () => Date;
  installMap?: InstallMap;
  github?: GitHubPort | null;
  vercel?: VercelPort | null;
  inspectSql?: (sql: string) => SchemaInspectResult;
  lock?: PromoteLockPort;
  audit?: PromoteAuditPort;
};

const STILL_SERVING =
  "The previous version is still serving. Vercel only switches this install's domain when a Production deploy is READY.";

export const FLOATING_TARGET_REFS = new Set([
  "latest",
  "main",
  "stable",
  "next",
  "HEAD",
  "origin/main",
]);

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

export type PromoteBotIdentity = { name: string; email: string };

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

export type ProductionTargetCheck =
  | { ok: true }
  | { ok: false; reason: string; message: string };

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

function sameCode(running: GitHubCommit | null, available: GitHubCommit | null): boolean {
  if (!running || !available) return false;
  if (running.sha === available.sha) return true;
  if (running.treeSha && available.treeSha && running.treeSha === available.treeSha) {
    return true;
  }
  const equiv = blessedEquivalentSha(running, running.sha);
  return Boolean(equiv && equiv === available.sha);
}

function vercelStateFromRaw(raw: string | null | undefined): DeploySnapshot["state"] {
  const u = raw?.toUpperCase();
  if (
    u === "READY" ||
    u === "BUILDING" ||
    u === "ERROR" ||
    u === "QUEUED" ||
    u === "CANCELED"
  ) {
    return u;
  }
  if (!raw) return null;
  return "UNKNOWN";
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

export type PromoteInput = {
  /** Exact SHA or `vX.Y.Z` tag. Defaults to the blessed `release` tip. */
  target?: string | null;
  /** MCP: false/omitted is a dry-run plan. The UI button passes true. */
  confirm: boolean;
  /** Who initiated this attempt. Required for confirm=true writes. */
  actor?: PromoteActor | null;
};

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

export type MigrationDeltaGate =
  | { ok: true }
  | { ok: false; reason: string; message: string };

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

export function createMemoryPromoteLock(
  now: () => number = Date.now,
): PromoteLockPort {
  const held = new Map<
    string,
    { holder: string; fence: string; expiresAt: number; committing: boolean }
  >();
  return {
    async acquire(installKey, holder) {
      const t = now();
      const existing = held.get(installKey);
      // A fresh existing claim always refuses, even when its holder string
      // matches this call's — the holder is derived from actor+target with
      // no per-request identity, so two genuinely concurrent calls from the
      // same actor targeting the same commit would otherwise both read
      // "it's mine" and both proceed. Idempotent retries are handled
      // separately via existingPromotionOutcome after a refused acquire.
      // A COMMITTING claim is NEVER reclaimable by TTL, no matter how
      // stale — see the `renew` comment below for why.
      if (existing && (existing.committing || existing.expiresAt > t)) {
        return { ok: false, holder: existing.holder };
      }
      const fence = randomUUID();
      held.set(installKey, {
        holder,
        fence,
        expiresAt: t + PROMOTE_LOCK_TTL_MS,
        committing: false,
      });
      return { ok: true, fence };
    },
    async renew(installKey, holder, fence) {
      // A matching fence is proof no one else has reclaimed this
      // installKey since our acquire. Beyond just extending the TTL, this
      // marks the claim COMMITTING: an in-flight remote write (the ref
      // PATCH) cannot itself be fenced by any token, since the token check
      // and the network call are unavoidably two separate steps -- a
      // caller could pass this exact check and then still stall past any
      // TTL before its PATCH lands, letting a reclaiming caller's PATCH
      // race it and get silently overwritten. The only way to make that
      // actually impossible (not just less likely) is: once a caller
      // reaches this point, NOTHING may reclaim its lease until it
      // explicitly releases -- a genuinely crashed caller now blocks
      // future promotes for this install until an operator manually
      // clears the stuck claim, which is the deliberate tradeoff for
      // closing the race rather than narrowing it.
      const existing = held.get(installKey);
      if (existing?.holder === holder && existing.fence === fence) {
        existing.expiresAt = now() + PROMOTE_LOCK_TTL_MS;
        existing.committing = true;
        return { ok: true };
      }
      return { ok: false };
    },
    async release(installKey, holder, fence) {
      // Match on fence, not holder: a stale caller (e.g. one that stalled
      // past the TTL) whose own release arrives late must not be able to
      // release or complete a DIFFERENT, later acquisition that reclaimed
      // the same installKey+holder in the meantime.
      const existing = held.get(installKey);
      if (existing?.holder === holder && existing.fence === fence) {
        held.delete(installKey);
      }
    },
  };
}

export function createMemoryPromoteAudit(): PromoteAuditPort & {
  entries: PromoteAuditEntry[];
} {
  const entries: PromoteAuditEntry[] = [];
  return {
    entries,
    async record(entry) {
      entries.push(entry);
    },
  };
}

async function defaultPromoteLock(): Promise<PromoteLockPort> {
  const { prisma } = await import("@/lib/db");
  const { Prisma } = await import("@prisma/client");
  return {
    async acquire(installKey, holder) {
      const claimedAt = new Date();
      const staleBefore = new Date(claimedAt.getTime() - PROMOTE_LOCK_TTL_MS);
      // The stored requestHash is holder+fence, not holder alone: holder is
      // actor+target only (identical across a caller's own retries), so it
      // cannot fence a stale caller's later release() against a DIFFERENT
      // acquisition that reclaimed the same installKey+holder in the
      // meantime. Only the exact holder+fence pair returned from a
      // successful acquire may release it.
      const fence = randomUUID();
      const fencedHolder = `${holder}#${fence}`;
      try {
        await prisma.idempotencyClaim.create({
          data: {
            scope: PROMOTE_LOCK_SCOPE,
            idempotencyKey: installKey,
            requestHash: fencedHolder,
            status: "CLAIMED",
            claimedAt,
          },
        });
        return { ok: true, fence };
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? String((error as { code: unknown }).code)
            : "";
        if (code !== "P2002") throw error;
      }
      const existing = await prisma.idempotencyClaim.findUnique({
        where: {
          scope_idempotencyKey: {
            scope: PROMOTE_LOCK_SCOPE,
            idempotencyKey: installKey,
          },
        },
      });
      // A fresh CLAIMED row always refuses, even when requestHash matches
      // this call's holder: holder is actor+target only (no per-request
      // id), so two genuinely concurrent calls from the same actor and
      // target would otherwise both read the same fresh row as "mine" and
      // both proceed into the critical section. Idempotent retries are
      // handled separately via existingPromotionOutcome after a refusal.
      const updated = await prisma.idempotencyClaim.updateMany({
        where: {
          scope: PROMOTE_LOCK_SCOPE,
          idempotencyKey: installKey,
          OR: [
            { status: { in: ["FAILED", "COMPLETED"] } },
            {
              status: "CLAIMED",
              claimedAt: { lt: staleBefore },
              // COMMITTING claims are excluded from stale reclaim no matter
              // how old -- see the `renew` comment below for why.
              NOT: { requestHash: { endsWith: PROMOTE_LOCK_COMMITTING_SUFFIX } },
            },
          ],
        },
        data: {
          status: "CLAIMED",
          requestHash: fencedHolder,
          claimedAt,
          completedAt: null,
          result: Prisma.JsonNull,
          lastError: null,
          attempts: { increment: 1 },
        },
      });
      if (updated.count === 1) return { ok: true, fence };
      return { ok: false, holder: existing?.requestHash ?? null };
    },
    async renew(installKey, holder, fence) {
      // A matching requestHash is proof no one else has reclaimed this
      // installKey since our acquire. Beyond extending claimedAt, this
      // marks the claim COMMITTING (a requestHash suffix, not a schema
      // change) so the stale-reclaim query above can never touch it again.
      // An in-flight remote write (the ref PATCH) cannot itself be fenced
      // by any token, since the token check and the network call are
      // unavoidably two separate steps -- a caller could pass this exact
      // check and then still stall past any TTL before its PATCH lands,
      // letting a reclaiming caller's PATCH race it and get silently
      // overwritten. The only way to make that actually impossible (not
      // just less likely) is: once a caller reaches this point, NOTHING
      // may reclaim its lease until it explicitly releases -- a genuinely
      // crashed caller now blocks future promotes for this install until
      // an operator manually clears the stuck claim, which is the
      // deliberate tradeoff for closing the race rather than narrowing it.
      const updated = await prisma.idempotencyClaim.updateMany({
        where: {
          scope: PROMOTE_LOCK_SCOPE,
          idempotencyKey: installKey,
          requestHash: `${holder}#${fence}`,
          status: "CLAIMED",
        },
        data: {
          claimedAt: new Date(),
          requestHash: `${holder}#${fence}${PROMOTE_LOCK_COMMITTING_SUFFIX}`,
        },
      });
      return { ok: updated.count === 1 };
    },
    async release(installKey, holder, fence) {
      await prisma.idempotencyClaim.updateMany({
        where: {
          scope: PROMOTE_LOCK_SCOPE,
          idempotencyKey: installKey,
          requestHash: {
            in: [
              `${holder}#${fence}`,
              `${holder}#${fence}${PROMOTE_LOCK_COMMITTING_SUFFIX}`,
            ],
          },
          status: "CLAIMED",
        },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
          result: { released: true },
        },
      });
    },
  };
}

async function defaultPromoteAudit(): Promise<PromoteAuditPort> {
  const { prisma } = await import("@/lib/db");
  return {
    async record(entry) {
      await prisma.auditLog.create({
        data: {
          actorType: entry.actorType,
          actorId: entry.actorId,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId,
          diff: entry.diff as Prisma.InputJsonValue,
        },
      });
    },
  };
}

async function recordPromoteAudit(
  audit: PromoteAuditPort | undefined,
  args: {
    actor: PromoteActor;
    identity: InstallIdentity | null;
    input: PromoteInput;
    result: PromoteResult;
    previousSha: string | null;
  },
): Promise<void> {
  try {
    const port = audit ?? (await defaultPromoteAudit());
    await port.record({
      actorType: args.actor.actorType,
      actorId: args.actor.actorId,
      action: args.input.confirm ? "install.promote" : "install.promote.dry_run",
      entityType: "install_pin",
      entityId: args.identity?.installKey ?? "unknown",
      diff: {
        ok: args.result.ok,
        state: args.result.state,
        reason: args.result.ok ? null : args.result.reason,
        errorMessage: args.result.ok ? null : args.result.message,
        // Recorded regardless of outcome — a failed attempt's row must still
        // be able to answer "what was requested," not just what happened.
        requestedTarget: args.input.target ?? null,
        pinBranch: args.identity?.pinBranch ?? null,
        targetSha: args.result.ok ? args.result.targetSha : null,
        previousSha: args.previousSha,
        promotionSha: args.result.ok ? args.result.promotionSha : null,
        freezeOverride: false,
        confirm: args.input.confirm,
      },
    });
  } catch (error) {
    // Audit must not mask the promote result after a pin write, but a
    // silent audit-write failure after a real production pin move must
    // still be observable somewhere.
    log.error("promote audit record failed", error, {
      actorId: args.actor.actorId,
      installKey: args.identity?.installKey ?? null,
    });
  }
}

export function createGithubPort(
  env: StatusEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): GitHubPort {
  const token = githubTokenFromEnv(env);
  if (!token) {
    throw new Error(`${GITHUB_INSTALL_PROMOTE_TOKEN_ENV} is not configured`);
  }
  const { owner, repo } = githubRepoFromEnv(env);
  const base = `${GITHUB_API}/repos/${owner}/${repo}`;

  async function gh(path: string, init?: RequestInit): Promise<Response> {
    return fetchImpl(`${base}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
        ...(init?.headers ?? {}),
      },
    });
  }

  return {
    async getRef(branch) {
      const res = await gh(`/git/ref/heads/${branch}`);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`GitHub getRef ${branch} failed: ${res.status}`);
      }
      const body = (await res.json()) as { object?: { sha?: string } };
      return body.object?.sha ?? null;
    },
    async getCommit(sha) {
      const res = await gh(`/commits/${encodeURIComponent(sha)}`);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`GitHub getCommit failed: ${res.status}`);
      }
      const body = (await res.json()) as {
        sha?: string;
        commit?: {
          tree?: { sha?: string };
          message?: string;
          author?: { date?: string; name?: string };
        };
        parents?: { sha?: string }[];
      };
      if (!body.sha || !body.commit?.tree?.sha) return null;
      return {
        sha: body.sha,
        treeSha: body.commit.tree.sha,
        parentShas: (body.parents ?? []).map((p) => p.sha).filter((s): s is string => Boolean(s)),
        message: body.commit.message ?? "",
        date: body.commit.author?.date ?? null,
        author: body.commit.author?.name ?? null,
      };
    },
    async compare(base, head) {
      const res = await gh(
        `/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
      );
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`GitHub compare failed: ${res.status}`);
      }
      const body = (await res.json()) as {
        status?: string;
        ahead_by?: number;
        behind_by?: number;
        total_commits?: number;
        commits?: {
          sha?: string;
          commit?: { message?: string; author?: { date?: string; name?: string } };
        }[];
        files?: { filename?: string; status?: string }[];
      };
      const status = body.status;
      if (
        status !== "ahead" &&
        status !== "behind" &&
        status !== "identical" &&
        status !== "diverged"
      ) {
        return null;
      }
      const commitsRaw = body.commits ?? [];
      const filesRaw = body.files ?? [];
      const totalCommits = body.total_commits ?? commitsRaw.length;
      const truncated =
        filesRaw.length >= GITHUB_COMPARE_FILES_CAP ||
        totalCommits > commitsRaw.length ||
        commitsRaw.length >= GITHUB_COMPARE_COMMITS_CAP;
      return {
        status,
        aheadBy: body.ahead_by ?? 0,
        behindBy: body.behind_by ?? 0,
        totalCommits,
        truncated,
        commits: commitsRaw
          .filter((c) => c.sha)
          .map((c) => ({
            sha: c.sha as string,
            shortSha: shortSha(c.sha) as string,
            message: plainCommitMessage(c.commit?.message ?? ""),
            date: c.commit?.author?.date ?? null,
            author: c.commit?.author?.name ?? null,
          })),
        files: filesRaw
          .filter((f) => f.filename)
          .map((f) => ({
            filename: f.filename as string,
            status: f.status ?? "modified",
          })),
      };
    },
    async getMigrationFiles(ref) {
      const commit = await this.getCommit(ref);
      if (!commit) return null;
      const res = await gh(
        `/git/trees/${encodeURIComponent(commit.treeSha)}?recursive=1`,
      );
      // A 404 (or a 200 with no `tree` field) means the tree could not be
      // read — that is missing information, not proof the directory is
      // empty. Fail closed like any other unresolvable index: the caller
      // refuses to promote on a null index rather than treating "we
      // couldn't look" as "nothing changed."
      if (!res.ok) {
        if (res.status === 404) return null;
        throw new Error(`GitHub getTree failed: ${res.status}`);
      }
      const body = (await res.json()) as {
        truncated?: boolean;
        tree?: { path?: string; sha?: string; type?: string }[];
      };
      if (!body.tree) return null;
      const files = body.tree
        .filter(
          (entry) =>
            entry.type === "blob" &&
            Boolean(entry.path) &&
            Boolean(entry.sha) &&
            entry.path!.startsWith("prisma/migrations/"),
        )
        .map((entry) => ({
          path: entry.path as string,
          sha: entry.sha as string,
        }));
      return { truncated: Boolean(body.truncated), files };
    },
    async getFileContent(path, ref) {
      const res = await gh(
        `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`,
      );
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new Error(`GitHub getFileContent failed: ${res.status}`);
      }
      const body = (await res.json()) as { content?: string; encoding?: string };
      if (!body.content) return null;
      if (body.encoding === "base64") {
        return Buffer.from(body.content.replace(/\n/g, ""), "base64").toString("utf8");
      }
      return body.content;
    },
    async listFreezeIssues() {
      const res = await gh(
        `/issues?state=open&labels=${encodeURIComponent(FREEZE_LABEL)}&per_page=20`,
      );
      if (!res.ok) {
        throw new Error(`GitHub freeze issues failed: ${res.status}`);
      }
      const body = (await res.json()) as { number?: number; title?: string; html_url?: string }[];
      if (!Array.isArray(body)) return [];
      return body
        .filter((i) => typeof i.number === "number")
        .map((i) => ({
          number: i.number as number,
          title: i.title ?? `#${i.number}`,
          url: i.html_url ?? "",
        }));
    },
    async createCommit({ message, tree, parents, author, committer }) {
      const res = await gh("/git/commits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          tree,
          parents,
          author,
          committer,
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`GitHub createCommit failed: ${res.status} ${text.slice(0, 200)}`);
      }
      const body = (await res.json()) as { sha?: string };
      if (!body.sha) throw new Error("GitHub createCommit returned no SHA");
      return { sha: body.sha };
    },
    async updateRef(branch, sha, expectedCurrentSha) {
      // KNOWN RESIDUAL RISK: the REST `PATCH /git/refs/:ref` used here has
      // no compare-and-swap parameter (nor does the GraphQL equivalent) --
      // the check below and the PATCH are two separate requests, so a
      // competing writer (a manual `git push --force` to this branch,
      // which this system's own docs describe as a normal part of
      // schema-changing releases) can still land in the gap and be
      // silently clobbered by this PATCH's force:true. A real atomic
      // alternative DOES exist on a different transport -- raw git push
      // supports `--force-with-lease=<ref>:<expectedSha>`, which the
      // remote honors as a true CAS -- but this code talks to GitHub over
      // the REST API, not a git transport, so adopting it would mean
      // authenticating and shelling a git push (or an equivalent smart-
      // HTTP client) instead of a simple fetch call. This GET-immediately-
      // before is the tightest window achievable while staying on the REST
      // API; closing it fully means either that git-transport rewrite, or
      // a different ref-management model entirely (e.g. requiring
      // PR-merge instead of direct force-push for ALL pin writers,
      // automated and manual alike).
      const current = await this.getRef(branch);
      if (current !== expectedCurrentSha) {
        throw new Error(
          `Pin branch ${branch} moved (expected ${shortSha(expectedCurrentSha)}, saw ${shortSha(current)}); refusing force update (lease failed).`,
        );
      }
      let patchError: Error | null = null;
      try {
        const res = await gh(`/git/refs/heads/${branch}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sha, force: true }),
        });
        if (!res.ok) {
          const text = await res.text();
          patchError = new Error(
            `GitHub updateRef failed: ${res.status} ${text.slice(0, 200)}`,
          );
        }
      } catch (err) {
        patchError =
          err instanceof Error ? err : new Error("GitHub updateRef network error");
      }
      let after: string | null = null;
      try {
        after = await this.getRef(branch);
      } catch (err) {
        if (patchError) throw patchError;
        throw err;
      }
      if (after === sha) return;
      if (patchError) throw patchError;
      throw new Error(
        `Pin branch ${branch} is ${shortSha(after)} after PATCH, expected ${shortSha(sha)}.`,
      );
    },
  };
}

export function createVercelPort(
  env: StatusEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): VercelPort {
  const token = env.VERCEL_TOKEN?.trim();
  if (!token) throw new Error("VERCEL_TOKEN is not configured");
  const teamId =
    env.VERCEL_ORG_ID?.trim() || env.VERCEL_TEAM_ID?.trim() || "";

  return {
    async listProductionDeployments(project) {
      const qs = new URLSearchParams({
        limit: "10",
        target: "production",
      });
      // Prefer id when Vercel injects it; otherwise look up by project name.
      const projectId = env.VERCEL_PROJECT_ID?.trim();
      if (projectId) qs.set("projectId", projectId);
      else qs.set("projectId", project);
      if (teamId) qs.set("teamId", teamId);

      const res = await fetchImpl(`${VERCEL_API}/v6/deployments?${qs.toString()}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "User-Agent": USER_AGENT,
        },
      });
      if (!res.ok) {
        throw new Error(`Vercel deployments failed: ${res.status}`);
      }
      const body = (await res.json()) as {
        deployments?: {
          uid?: string;
          state?: string;
          readyState?: string;
          url?: string;
          created?: number;
          createdAt?: number;
          meta?: { githubCommitSha?: string };
          gitSource?: { sha?: string };
        }[];
      };
      return (body.deployments ?? []).map((d) => {
        const created = d.createdAt ?? d.created;
        return {
          uid: d.uid ?? null,
          state: vercelStateFromRaw(d.readyState ?? d.state),
          url: d.url ? `https://${d.url}` : null,
          createdAt: typeof created === "number" ? new Date(created).toISOString() : null,
          sha: d.meta?.githubCommitSha ?? d.gitSource?.sha ?? null,
        };
      });
    },
  };
}
