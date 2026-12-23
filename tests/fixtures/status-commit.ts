/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { StatusEnv } from "@/lib/status";

export const vercelCommit = "abcdef0123".repeat(4);
export const sourceCommit = "123456789a".repeat(4);

export const statusCommitCases: {
  label: string;
  env: StatusEnv;
  commitSha: string | null;
  version: string | null;
}[] = [
  { label: "Vercel", env: { VERCEL_GIT_COMMIT_SHA: vercelCommit }, commitSha: vercelCommit, version: "abcdef0" },
  { label: "self-hosted", env: { SOURCE_COMMIT: sourceCommit }, commitSha: sourceCommit, version: "1234567" },
  { label: "Vercel precedence", env: { VERCEL_GIT_COMMIT_SHA: vercelCommit, SOURCE_COMMIT: sourceCommit }, commitSha: vercelCommit, version: "abcdef0" },
  { label: "uppercase hex", env: { SOURCE_COMMIT: sourceCommit.toUpperCase() }, commitSha: sourceCommit.toUpperCase(), version: "1234567" },
  { label: "package fallback", env: { npm_package_version: "1.2.3" }, commitSha: null, version: "1.2.3" },
  { label: "missing identity", env: {}, commitSha: null, version: null },
  ...["", " ", "main", "/srv/conference", "abcdef0", "g".repeat(40), "a".repeat(39), "a".repeat(41), "a".repeat(64), `${sourceCommit}\n`, ` ${sourceCommit}`, `${sourceCommit}-dirty`].flatMap((value) =>
    ["VERCEL_GIT_COMMIT_SHA", "SOURCE_COMMIT"].map((key) => ({
      label: `invalid ${key}: ${JSON.stringify(value)}`,
      env: { [key]: value, npm_package_version: "1.2.3" },
      commitSha: null,
      version: "1.2.3",
    }))
  ),
  { label: "invalid Vercel does not mask itself with self-hosted identity", env: { VERCEL_GIT_COMMIT_SHA: "invalid", SOURCE_COMMIT: sourceCommit, npm_package_version: "1.2.3" }, commitSha: null, version: "1.2.3" },
  { label: "empty Vercel fails to package fallback", env: { VERCEL_GIT_COMMIT_SHA: "", SOURCE_COMMIT: sourceCommit, npm_package_version: "1.2.3" }, commitSha: null, version: "1.2.3" },
];
