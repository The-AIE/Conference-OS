/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Reports pull requests that are green and waiting on an independent review
 * for longer than a threshold, so a reviewer that has gone quiet is noticed
 * the same day instead of when someone asks why nothing merged.
 *
 * merge-on-green merges only on an exact-head review from a provider marked
 * `independentReviewer` in .github/review-evidence-trust.json. This script
 * changes nothing about that rule. It reads, and with --post it keeps one
 * open issue listing the waiting pull requests and closes it when none wait.
 *
 * Env: GITHUB_TOKEN, GITHUB_REPOSITORY. Flags: --post, --threshold-minutes N.
 */

import { readFile } from "node:fs/promises";

import { getMainModuleStatus } from "./lib/is-main.mjs";
import { REQUIRED_CHECK_NAMES } from "./merge-on-green.mjs";

export const REPORT_TITLE = "Independent review is overdue";
export const DEFAULT_THRESHOLD_MINUTES = 120;
const PASSING = new Set(["success", "neutral", "skipped"]);

const lower = (value) => String(value ?? "").toLowerCase();

export function independentReviewers(trustConfig) {
  return (trustConfig?.trustedCommentProviders ?? []).filter(
    (provider) => provider.independentReviewer === true
  );
}

// A reviewer has answered this head when an authenticated comment of its own
// carries a review-evidence block for the head with a pass or fail result and
// a VERDICT line. A progress note that only mentions the head is not an answer.
const EVIDENCE_BLOCK = /<!--\s*review-evidence:v1\b([\s\S]*?)-->/gi;

export function isVerdictFor(body, headSha) {
  const text = String(body ?? "");
  if (!/^\s*VERDICT:\s*\S+/im.test(text)) return false;
  for (const match of text.matchAll(EVIDENCE_BLOCK)) {
    const head = /^\s*head-sha:\s*([0-9a-f]{40})\s*$/im.exec(match[1]);
    const result = /^\s*result:\s*(pass|fail)\s*$/im.exec(match[1]);
    if (head && result && lower(head[1]) === lower(headSha)) return true;
  }
  return false;
}

export function reviewedBy(comments, reviewers, headSha) {
  return reviewers.filter((provider) =>
    (comments ?? []).some(
      (comment) =>
        lower(comment?.user?.login) === lower(provider.actor) &&
        Number(comment?.performed_via_github_app?.id) === Number(provider.appId) &&
        comment?.performed_via_github_app?.slug === provider.appSlug &&
        isVerdictFor(comment?.body, headSha)
    )
  );
}

// The moment the head became reviewable: when its last required check passed.
// null while any required check is missing, running or not passing.
export function greenSince(checkRuns, headSha) {
  let latest = 0;
  for (const name of REQUIRED_CHECK_NAMES) {
    const runs = (checkRuns ?? [])
      .filter((run) => run?.name === name && lower(run?.head_sha) === lower(headSha))
      .sort((a, b) => Date.parse(b?.started_at ?? 0) - Date.parse(a?.started_at ?? 0));
    const run = runs[0];
    if (!run || lower(run.status) !== "completed" || !PASSING.has(lower(run.conclusion))) {
      return null;
    }
    const completed = Date.parse(run.completed_at ?? run.started_at ?? "");
    if (!Number.isFinite(completed)) return null;
    latest = Math.max(latest, completed);
  }
  return latest;
}

export function overdueIndependentReviews({
  pulls,
  trustConfig,
  now = Date.now(),
  thresholdMinutes = DEFAULT_THRESHOLD_MINUTES,
}) {
  const reviewers = independentReviewers(trustConfig);
  return (pulls ?? [])
    .flatMap((pull) => {
      if (pull?.draft === true || lower(pull?.state ?? "open") !== "open") return [];
      const since = greenSince(pull.checkRuns, pull.headSha);
      if (since === null) return [];
      if (reviewedBy(pull.comments, reviewers, pull.headSha).length > 0) return [];
      const waitedMinutes = Math.floor((now - since) / 60000);
      if (waitedMinutes < thresholdMinutes) return [];
      return [{ number: pull.number, title: pull.title, headSha: pull.headSha, waitedMinutes }];
    })
    .sort((a, b) => b.waitedMinutes - a.waitedMinutes || a.number - b.number);
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

export function renderReport({ overdue, trustConfig, thresholdMinutes, now = Date.now() }) {
  const reviewers = independentReviewers(trustConfig)
    .map((provider) => `\`${provider.appSlug}\``)
    .join(", ");
  const rows = overdue
    .map(
      (pull) =>
        `| #${pull.number} | \`${pull.headSha.slice(0, 8)}\` | ${duration(pull.waitedMinutes)} |`
    )
    .join("\n");
  return [
    `${overdue.length} pull request(s) have passed their required checks and have had no independent review of the current head for more than ${duration(thresholdMinutes)}.`,
    "",
    "| Pull request | Head | Green and waiting |",
    "|---|---|---|",
    rows,
    "",
    `Reviewers that can answer: ${reviewers || "none configured"}. A reviewer cannot pass a head its own vendor wrote.`,
    "",
    "Nothing merges until one of them posts a verdict for the exact head. If a reviewer is offline, start it. This report closes itself when no pull request is waiting.",
    "",
    `Checked ${new Date(now).toISOString()}.`,
  ].join("\n");
}

function createGh(token, fetchImpl = globalThis.fetch) {
  return async function gh(path, init = {}) {
    const response = await fetchImpl(`https://api.github.com${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": "2022-11-28",
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub ${init.method ?? "GET"} ${path} returned ${response.status}`);
    }
    return response.status === 204 ? null : response.json();
  };
}

async function paged(gh, path, field) {
  const items = [];
  for (let page = 1; page <= 20; page += 1) {
    const batch = await gh(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    const rows = Array.isArray(batch) ? batch : (batch?.[field] ?? []);
    items.push(...rows);
    if (rows.length < 100) break;
  }
  return items;
}

async function main(argv) {
  const post = argv.includes("--post");
  const flag = argv.indexOf("--threshold-minutes");
  const thresholdMinutes = flag === -1 ? DEFAULT_THRESHOLD_MINUTES : Number(argv[flag + 1]);
  if (!Number.isInteger(thresholdMinutes) || thresholdMinutes < 1) {
    throw new Error("--threshold-minutes needs a whole number of minutes");
  }
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are required");
  const gh = createGh(token);
  const trustConfig = JSON.parse(
    await readFile(new URL("../.github/review-evidence-trust.json", import.meta.url), "utf8")
  );
  const open = await paged(gh, `/repos/${repo}/pulls?state=open`);
  const pulls = [];
  for (const pull of open) {
    if (pull.draft) continue;
    const headSha = pull.head?.sha;
    pulls.push({
      number: pull.number,
      title: pull.title,
      draft: pull.draft,
      state: pull.state,
      headSha,
      checkRuns: await paged(gh, `/repos/${repo}/commits/${headSha}/check-runs`, "check_runs"),
      comments: await paged(gh, `/repos/${repo}/issues/${pull.number}/comments`),
    });
  }
  const overdue = overdueIndependentReviews({ pulls, trustConfig, thresholdMinutes });
  console.log(JSON.stringify({ overdue }));
  if (!post) return;

  const existing = (await paged(gh, `/repos/${repo}/issues?state=open`)).find(
    (issue) => !issue.pull_request && issue.title === REPORT_TITLE
  );
  if (overdue.length === 0) {
    if (existing) {
      await gh(`/repos/${repo}/issues/${existing.number}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "closed", state_reason: "completed" }),
      });
    }
    return;
  }
  const body = renderReport({ overdue, trustConfig, thresholdMinutes });
  if (existing) {
    await gh(`/repos/${repo}/issues/${existing.number}`, {
      method: "PATCH",
      body: JSON.stringify({ body }),
    });
  } else {
    await gh(`/repos/${repo}/issues`, {
      method: "POST",
      body: JSON.stringify({ title: REPORT_TITLE, body }),
    });
  }
}

if (getMainModuleStatus(import.meta.url) === "main") {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[independent-review-overdue] ${error.message}`);
    process.exitCode = 1;
  });
}
