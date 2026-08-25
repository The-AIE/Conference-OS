/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

// Requests an advisory Devin Review for a pull-request head. An automated
// first-pass review is never a merge gate, so every failure mode here — missing
// configuration, transport failure, timeout, non-2xx status, or an unparsable
// response — resolves to a GitHub warning or notice instead of a failed step.

import { isMainModule } from "./lib/is-main.mjs";

const DEFAULT_TIMEOUT_MS = 60_000;

export const REVIEW_API_ORIGIN = "https://api.devin.ai";

export function reviewRequestUrl(orgId) {
  return `${REVIEW_API_ORIGIN}/v3/organizations/${encodeURIComponent(orgId)}/pr-reviews`;
}

function describeAcceptedReview(payload) {
  if (!payload || typeof payload !== "object") {
    return "Devin Review accepted; response body was not the documented object.";
  }
  const { status, repo_path: repoPath, pr_number: prNumber, commit_sha: commitSha } = payload;
  const target = repoPath && prNumber ? `${repoPath}#${prNumber}` : "the pull request";
  return `Devin Review ${status ?? "accepted"} for ${target}${commitSha ? ` at ${commitSha}` : ""}.`;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function describeFailure(status, payload, bodyText) {
  const detail =
    (payload && typeof payload === "object" && (payload.detail || payload.title)) ||
    (bodyText ? bodyText.slice(0, 300) : "");
  return `Devin Review request failed with HTTP ${status}${detail ? `: ${detail}` : "."}`;
}

/**
 * Resolves to `{ level, message }` where `level` is "notice" or "warning".
 * Never rejects: the caller must not fail a pull request over an advisory review.
 */
export async function requestDevinReview({
  orgId,
  apiKey,
  prUrl,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!orgId || !apiKey) {
    return {
      level: "warning",
      message:
        "DEVIN_API_KEY secret or DEVIN_ORG_ID variable is unset; skipping Devin Review.",
    };
  }
  if (!prUrl) {
    return { level: "warning", message: "No pull-request URL resolved; skipping Devin Review." };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(reviewRequestUrl(orgId), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pr_url: prUrl }),
      signal: controller.signal,
    });

    if (response.ok) {
      return { level: "notice", message: describeAcceptedReview(await readJson(response)) };
    }
    if (response.status === 409) {
      return {
        level: "notice",
        message: "A Devin Review for this head is already queued or running.",
      };
    }
    const payload = await readJson(response);
    return { level: "warning", message: describeFailure(response.status, payload, null) };
  } catch (error) {
    const reason = error?.name === "AbortError" ? `timed out after ${timeoutMs}ms` : error?.message;
    return {
      level: "warning",
      message: `Devin Review request could not be delivered: ${reason ?? "unknown transport error"}.`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function readFlag(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

export async function main(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const { level, message } = await requestDevinReview({
    orgId: env.DEVIN_ORG_ID,
    apiKey: env.DEVIN_API_KEY,
    prUrl: readFlag(argv, "pr-url"),
  });
  log(`::${level}::${message}`);
}

if (isMainModule(import.meta.url)) {
  // Advisory only: exit 0 regardless of outcome.
  await main();
}
