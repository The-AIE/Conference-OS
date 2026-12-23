/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { StatusEnv } from "@/lib/status";
import type { BLESSED_RELEASE_REF } from "./constants";

// Public types for status, promotion, the GitHub and Vercel ports, and the install map.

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

export type PromoteBotIdentity = { name: string; email: string };

export type ProductionTargetCheck =
  | { ok: true }
  | { ok: false; reason: string; message: string };

export type PromoteInput = {
  /** Exact SHA or `vX.Y.Z` tag. Defaults to the blessed `release` tip. */
  target?: string | null;
  /** MCP: false/omitted is a dry-run plan. The UI button passes true. */
  confirm: boolean;
  /** Who initiated this attempt. Required for confirm=true writes. */
  actor?: PromoteActor | null;
};

export type MigrationDeltaGate =
  | { ok: true }
  | { ok: false; reason: string; message: string };
