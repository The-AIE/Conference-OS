/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { StatusEnv } from "@/lib/status";
import {
  GITHUB_INSTALL_PROMOTE_TOKEN_ENV,
  FREEZE_LABEL,
  GITHUB_COMPARE_FILES_CAP,
  GITHUB_COMPARE_COMMITS_CAP,
  USER_AGENT,
} from "./constants";
import type { GitHubPort } from "./types";
import {
  shortSha,
  plainCommitMessage,
} from "./format";
import {
  githubTokenFromEnv,
  githubRepoFromEnv,
} from "./install-target";

// GitHub REST adapter that reads refs and writes the pin.

const GITHUB_API = "https://api.github.com";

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
