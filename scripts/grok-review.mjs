/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function gh(args, env = process.env) {
  const { stdout } = await execFileAsync("gh", args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    env,
  });
  return stdout;
}

async function pullRequestDiff(repo, number) {
  return gh([
    "api",
    `repos/${repo}/pulls/${number}`,
    "-H",
    "Accept: application/vnd.github.v3.diff",
  ]);
}

function promptFor(diff, repo, number) {
  return [
    `Review routine pull request ${repo}#${number}.`,
    "Focus on correctness, regressions, security footguns, and missing tests.",
    "This review is advisory only. Return concise findings and a recommendation.",
    "End your reply with exactly one final line: VERDICT: PASS or VERDICT: FAIL.",
    "",
    "Pull request diff:",
    diff,
  ].join("\n");
}

export function parseVerdict(reviewText) {
  if (typeof reviewText !== "string") return "fail";
  const lines = reviewText.split(/\r?\n/);
  const verdictLines = lines.filter((line) =>
    /^VERDICT:\s*(?:PASS|FAIL)\s*$/i.test(line.trim())
  );
  const lastNonEmpty = [...lines]
    .reverse()
    .find((line) => line.trim().length > 0)
    ?.trim();
  return verdictLines.length === 1 &&
    /^VERDICT:\s*PASS\s*$/i.test(lastNonEmpty ?? "")
    ? "pass"
    : "fail";
}

export function sanitizeAdvisory(text) {
  return String(text)
    .replace(/review-evidence:v1/gi, "review-evidence\u200b:v1")
    .replace(/owner-review-attestation:v1/gi, "owner-review-attestation\u200b:v1")
    .replace(/<!--/g, "<! --")
    .replace(/-->/g, "-- >");
}

async function reviewWithGrok(prompt) {
  const response = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.XAI_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.GROK_MODEL || "grok-code-fast-1",
      temperature: 0.1,
      messages: [
        {
          role: "system",
          content:
            "You are a careful software reviewer. Do not claim authority to merge.",
        },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(
      `xAI API returned ${response.status}: ${await response.text()}`
    );
  }
  const payload = await response.json();
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new Error("xAI API returned no review content");
  }
  return content.trim();
}

async function postAdvisory(repo, number) {
  const diff = await pullRequestDiff(repo, number);
  const review = await reviewWithGrok(promptFor(diff, repo, number));
  await postAdvisoryComment(repo, number, review);
}

async function postAdvisoryComment(repo, number, review, prefix = "") {
  const advisoryBody = `### Grok routine review (advisory)\n\n${prefix}${sanitizeAdvisory(review)}\n\n_Grok output is advisory; it is not authenticated merge evidence._`;
  await gh(["pr", "comment", number, "--repo", repo, "--body", advisoryBody]);
}

// Authenticated `review-evidence:v1` path. Runs ONLY in the dedicated-identity
// step, where GH_TOKEN is a locked-down Grok bot PAT (never the workflow's
// GITHUB_TOKEN / github-actions[bot]). Fails closed unless that token's own
// GitHub identity is explicitly listed with a `routine` capability in
// `.github/review-evidence-trust.json`.
async function postEvidence(repo, number) {
  const identity = JSON.parse(await gh(["api", "user"]));
  const trustConfig = JSON.parse(
    await readFile(
      new URL("../.github/review-evidence-trust.json", import.meta.url),
      "utf8"
    )
  );
  const trusted = (trustConfig.trustedCommentProviders ?? []).some(
    (provider) =>
      provider.actor === identity.login &&
      Array.isArray(provider.capabilities) &&
      provider.capabilities.includes("routine")
  );
  if (!trusted) {
    throw new Error(
      `Grok evidence identity ${identity.login} is not a trusted routine provider; refusing to post authenticated evidence`
    );
  }
  const diff = await pullRequestDiff(repo, number);
  const review = await reviewWithGrok(promptFor(diff, repo, number));
  if (parseVerdict(review) !== "pass") {
    await postAdvisoryComment(
      repo,
      number,
      review,
      "Grok did not issue an authoritative PASS verdict; no evidence was posted.\n\n"
    );
    throw new Error("Grok review did not produce a final VERDICT: PASS");
  }
  const head = JSON.parse(await gh(["api", `repos/${repo}/pulls/${number}`]))
    .head.sha;
  const evidenceBody = `<!-- review-evidence:v1\nhead-sha: ${head}\nresult: pass\n-->`;
  await gh(["pr", "comment", number, "--repo", repo, "--body", evidenceBody]);
}

async function main() {
  const repo = process.env.GH_REPO;
  const number = process.env.PR_NUMBER;
  if (!repo || !number) throw new Error("GH_REPO and PR_NUMBER are required");
  if (!process.env.XAI_API_KEY) return;

  if (process.env.POST_GROK_EVIDENCE === "1") {
    await postEvidence(repo, number);
    return;
  }
  await postAdvisory(repo, number);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    process.stderr.write(`Grok routine review failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
