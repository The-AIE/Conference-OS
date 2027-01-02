/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  linkedIssueNumbers,
  ownerIssueGate,
  ownerLoginFromRequiredCheckWorkflow,
} from "./merge-on-green.mjs";

const execFileAsync = promisify(execFile);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

/**
 * Read-only intake check. Reuses the captain's exact same-repository reference
 * parser and owner-issue gate. This is not a merge verdict or a CI gate.
 */
export async function checkOwnerIssueIntake({ issueNumber, prBody, getIssue, ownerLogin }) {
  const numbers = positiveInteger(issueNumber)
    ? [issueNumber]
    : linkedIssueNumbers(prBody);
  let linkedIssues = null;
  try {
    linkedIssues = await Promise.all(numbers.map(async (number) => {
      const issue = await getIssue(number);
      if (!issue || issue.number !== number) throw new Error("unverified issue");
      return {
        number,
        author: issue.user?.login ?? null,
        isPullRequest: Boolean(issue.pull_request),
      };
    }));
  } catch {
    // Match the captain: an unreadable reference is not a pass.
  }
  const blocked = ownerIssueGate(linkedIssues, ownerLogin);
  return {
    eligibleForOwnerIssueGate: blocked === null,
    issueNumbers: numbers,
    reason: blocked?.reason ?? "owner-issue intake eligible; other merge checks still required",
  };
}

export function parseArguments(argv) {
  const options = { repo: process.env.GITHUB_REPOSITORY ?? "The-AIE/Conference-OS" };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (seen.has(flag)) throw new Error("duplicate intake argument");
    seen.add(flag);
    if (flag === "--repo" && value) options.repo = value;
    else if (flag === "--issue" && /^\d+$/.test(value ?? "") && positiveInteger(Number(value))) options.issueNumber = Number(value);
    else if (flag === "--pr" && /^\d+$/.test(value ?? "") && positiveInteger(Number(value))) options.prNumber = Number(value);
    else throw new Error("usage: --issue N or --pr N [--repo owner/name]");
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.repo) ||
      positiveInteger(options.issueNumber) === positiveInteger(options.prNumber)) {
    throw new Error("usage: --issue N or --pr N [--repo owner/name]");
  }
  return options;
}

async function ghJson(endpoint) {
  const { stdout } = await execFileAsync("gh", ["api", endpoint], { encoding: "utf8", timeout: 15000 });
  return JSON.parse(stdout);
}

async function main(argv) {
  const { repo, issueNumber, prNumber } = parseArguments(argv);
  let ownerLogin = null;
  try {
    const file = await ghJson(`repos/${repo}/contents/.github/workflows/pr-review-evidence.yml?ref=main`);
    if (file.encoding === "base64" && typeof file.content === "string") {
      ownerLogin = ownerLoginFromRequiredCheckWorkflow(Buffer.from(file.content, "base64").toString("utf8"));
    }
  } catch {
    // No local defaults: owner identity must come from the live policy.
  }
  let prBody;
  if (prNumber) {
    const pr = await ghJson(`repos/${repo}/pulls/${prNumber}`);
    if (pr.number !== prNumber || pr.base?.ref !== "main") {
      throw new Error("could not verify a pull request targeting main");
    }
    prBody = pr.body;
  }
  const result = await checkOwnerIssueIntake({
    issueNumber,
    prBody,
    getIssue: (number) => ghJson(`repos/${repo}/issues/${number}`),
    ownerLogin,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.eligibleForOwnerIssueGate) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write("Merge intake could not be verified. Check the arguments and authorized read access.\n");
    process.exitCode = 1;
  });
}
