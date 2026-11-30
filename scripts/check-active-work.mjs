/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { isMainModule } from "./lib/is-main.mjs";

export const CLAIM_RENEWAL_WINDOW_MS = 24 * 60 * 60 * 1000;

const CLAIM_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PLACEHOLDERS = new Set([
  "",
  "-",
  "<claim-slug>",
  "<exact-claim-slug>",
  "n/a",
  "na",
  "none",
  "tbd",
  "todo",
]);
const ALLOWED_ISOLATION = new Map([
  ["dedicated worktree", "dedicated worktree"],
  ["isolated hosted checkout", "isolated hosted checkout"],
]);
const MAX_RETRY_WAIT_MS = 5 * 60 * 1000;
const MAX_RATE_LIMIT_ATTEMPTS = 3;
const SECONDARY_RATE_LIMIT_RETRY_MS = 60 * 1000;
const SERVER_ERROR_RETRY_MS = 1000;

function normalizeField(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function isPlaceholder(value) {
  const normalized = normalizeField(value);
  return PLACEHOLDERS.has(normalized) || /^<[^>]+>$/.test(normalized);
}

function readUniqueBodyField(body, label) {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\s*-\\s+${escapedLabel}:\\s*(.*?)\\s*$`, "gim");
  const values = [...body.matchAll(pattern)].map((match) => match[1].trim());

  if (values.length === 0) {
    return { error: `PR body must contain exactly one "- ${label}:" field.` };
  }
  if (values.length > 1) {
    return { error: `PR body contains more than one "- ${label}:" field.` };
  }
  return { value: values[0] };
}

function parseClaimField(body) {
  const claimField = readUniqueBodyField(body, "Active-work claim");
  const errors = [];
  if (claimField.error) errors.push(claimField.error);

  const claimSlug = claimField.value ?? "";
  if (
    claimField.value !== undefined &&
    (isPlaceholder(claimSlug) || !CLAIM_SLUG_PATTERN.test(claimSlug))
  ) {
    errors.push(
      "Active-work claim must be a non-placeholder lowercase kebab-case slug."
    );
  }

  return { claimSlug, errors };
}

export function parsePullRequestMetadata(body) {
  const claim = parseClaimField(body);
  const isolationField = readUniqueBodyField(body, "Isolation");
  const errors = [...claim.errors];

  if (isolationField.error) errors.push(isolationField.error);

  const isolationValue = normalizeField(isolationField.value ?? "");
  const isolation = ALLOWED_ISOLATION.get(isolationValue);
  if (isolationField.value !== undefined && !isolation) {
    errors.push(
      'Isolation must be exactly "dedicated worktree" or "isolated hosted checkout".'
    );
  }

  return { claimSlug: claim.claimSlug, isolation, errors };
}

function parseGitHubTimestamp(value) {
  if (typeof value !== "string") return null;
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp;
}

export function latestClaimSignal(pullRequest) {
  const timestamps = [
    pullRequest?.created_at,
    pullRequest?.createdAt,
    pullRequest?.updated_at,
    pullRequest?.updatedAt,
  ]
    .map(parseGitHubTimestamp)
    .filter(Boolean);
  if (timestamps.length === 0) return null;
  return new Date(Math.max(...timestamps.map((timestamp) => timestamp.getTime())));
}

function liveClaimForPullRequest(pullRequest, now) {
  const claim = parseClaimField(pullRequest?.body ?? "");
  if (claim.errors.length > 0) {
    return { claim: null, errors: claim.errors, stale: false };
  }

  const signal = latestClaimSignal(pullRequest);
  if (!signal) {
    return {
      claim: null,
      errors: ["GitHub did not return a valid created_at or updated_at claim signal."],
      stale: false,
    };
  }

  const age = now.getTime() - signal.getTime();
  if (age < 0) {
    return {
      claim: null,
      errors: [
        `GitHub claim signal for PR #${pullRequest.number} is future-dated (${signal.toISOString()}).`,
      ],
      stale: false,
    };
  }
  if (age > CLAIM_RENEWAL_WINDOW_MS) {
    return { claim: null, errors: [], stale: true, signal };
  }

  return {
    claim: {
      slug: claim.claimSlug,
      pullRequestNumber: pullRequest.number,
      signal,
      url: pullRequest.html_url ?? pullRequest.url ?? null,
    },
    errors: [],
    stale: false,
    signal,
  };
}

/**
 * Return current, syntactically valid GitHub-native claims from open PRs.
 * Accepts both REST snake_case and `gh --json` camelCase timestamp shapes.
 */
export function collectLivePullRequestClaims(
  openPullRequests,
  now = new Date()
) {
  if (!Array.isArray(openPullRequests)) return [];
  const currentTime = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(currentTime.getTime())) return [];
  return openPullRequests
    .map((pullRequest) => liveClaimForPullRequest(pullRequest, currentTime).claim)
    .filter(Boolean);
}

export function validateGitHubClaimGate({
  pullRequestNumber,
  openPullRequests,
  now = new Date(),
}) {
  const errors = [];
  const currentTime = now instanceof Date ? now : new Date(now);

  if (Number.isNaN(currentTime.getTime())) {
    return {
      valid: false,
      errors: ["The active-work gate received an invalid current time."],
      claim: null,
      claimSlug: "",
      isolation: undefined,
    };
  }
  if (!Array.isArray(openPullRequests)) {
    return {
      valid: false,
      errors: ["GitHub's open pull request response was not an array."],
      claim: null,
      claimSlug: "",
      isolation: undefined,
    };
  }

  const target = openPullRequests.find(
    (pullRequest) => pullRequest?.number === pullRequestNumber
  );
  if (!target) {
    return {
      valid: false,
      errors: [
        `PR #${pullRequestNumber} is not visible in GitHub's open pull request API response.`,
      ],
      claim: null,
      claimSlug: "",
      isolation: undefined,
    };
  }

  const metadata = parsePullRequestMetadata(target.body ?? "");
  errors.push(...metadata.errors);

  const liveClaims = [];
  let targetClaimState = null;
  for (const pullRequest of openPullRequests) {
    const claimState = liveClaimForPullRequest(pullRequest, currentTime);
    if (pullRequest.number === pullRequestNumber) {
      targetClaimState = claimState;
      errors.push(...claimState.errors);
    }
    if (claimState.claim) liveClaims.push(claimState.claim);
  }

  if (metadata.claimSlug && targetClaimState?.stale) {
    errors.push(
      `Active-work claim "${metadata.claimSlug}" is older than the 24-hour renewal window (${targetClaimState.signal.toISOString()}) and is treated as absent. Refresh the PR's GitHub activity before rerunning the gate.`
    );
  }

  const matchingClaims = liveClaims.filter(
    ({ slug }) => slug === metadata.claimSlug
  );
  const ownClaim = matchingClaims.find(
    ({ pullRequestNumber: number }) => number === pullRequestNumber
  );

  if (
    metadata.claimSlug &&
    metadata.errors.length === 0 &&
    !targetClaimState?.stale &&
    !ownClaim
  ) {
    errors.push(
      `Active-work claim "${metadata.claimSlug}" is not a current GitHub-native claim on PR #${pullRequestNumber}.`
    );
  }
  if (ownClaim && matchingClaims.length > 1) {
    const numbers = matchingClaims
      .map(({ pullRequestNumber: number }) => `#${number}`)
      .join(", ");
    errors.push(
      `Active-work claim "${metadata.claimSlug}" is duplicated across open PRs ${numbers}; live claim slugs must be unique.`
    );
  }

  const uniqueErrors = [...new Set(errors)];
  return {
    valid: uniqueErrors.length === 0,
    errors: uniqueErrors,
    claim: ownClaim ?? null,
    claimSlug: metadata.claimSlug,
    isolation: metadata.isolation,
  };
}

export async function fetchOpenPullRequests({
  repository,
  token,
  fetchImpl = globalThis.fetch,
  nowImpl = Date.now,
  sleepImpl = (milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)),
}) {
  if (!REPOSITORY_PATTERN.test(repository ?? "")) {
    throw new Error(
      `GITHUB_REPOSITORY must use the owner/repository form; received "${repository ?? ""}".`
    );
  }
  if (!token) {
    throw new Error("GITHUB_TOKEN or GH_TOKEN is required to read GitHub claim state.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("This Node runtime does not provide fetch.");
  }
  if (typeof nowImpl !== "function" || typeof sleepImpl !== "function") {
    throw new Error("The active-work API retry clock and sleep must be functions.");
  }

  const startedAt = Number(nowImpl());
  if (!Number.isFinite(startedAt)) {
    throw new Error("The active-work API retry clock returned an invalid time.");
  }

  const header = (response, name) => response.headers?.get?.(name) ?? null;
  const errorDetails = async (response) => {
    let message = null;
    try {
      const body = await response.json();
      if (typeof body?.message === "string") message = body.message;
    } catch {
      // The status and selected rate-limit headers still explain the failure.
    }
    return {
      message,
      remaining: header(response, "x-ratelimit-remaining"),
      reset: header(response, "x-ratelimit-reset"),
      retryAfter: header(response, "retry-after"),
    };
  };
  const describeFailure = (response, details) =>
    `GitHub open pull request API request failed (${response.status} ${response.statusText}); ` +
    `x-ratelimit-remaining=${details.remaining ?? "not provided"}; ` +
    `x-ratelimit-reset=${details.reset ?? "not provided"}; ` +
    `retry-after=${details.retryAfter ?? "not provided"}; ` +
    `message=${JSON.stringify(details.message ?? "not provided")}.`;
  const rateLimitKind = (response, details) => {
    if (response.status !== 403 && response.status !== 429) return false;
    if (details.retryAfter !== null) return "retry-after";
    if (details.remaining === "0") return "primary";
    if (
      response.status === 429 ||
      /secondary rate limit|abuse detection/i.test(details.message ?? "")
    ) {
      return "secondary";
    }
    return null;
  };
  const rateLimitDelay = (details, attempt, kind) => {
    const retryAfterSeconds = Number(details.retryAfter);
    if (kind === "retry-after") {
      return Number.isFinite(retryAfterSeconds)
        ? Math.max(0, retryAfterSeconds * 1000)
        : Number.NaN;
    }
    if (kind === "primary") {
      const resetSeconds = Number(details.reset);
      if (details.reset !== null && Number.isFinite(resetSeconds)) {
        return Math.max(0, resetSeconds * 1000 - Number(nowImpl()));
      }
      return Number.NaN;
    }
    return SECONDARY_RATE_LIMIT_RETRY_MS * 2 ** (attempt - 1);
  };
  const waitToRetry = async (delay, failure, kind, details) => {
    const elapsed = Number(nowImpl()) - startedAt;
    if (kind === "primary" && !Number.isFinite(delay)) {
      throw new Error(
        `${failure} GitHub API primary rate limit is exhausted, but GitHub did not provide a valid reset time. Rerun after the quota resets.`
      );
    }
    if (
      kind === "primary" &&
      Number.isFinite(elapsed) &&
      elapsed >= 0 &&
      elapsed + delay > MAX_RETRY_WAIT_MS
    ) {
      const resetAt = new Date(Number(details.reset) * 1000).toISOString();
      throw new Error(
        `${failure} GitHub API primary rate limit is exhausted and resets at ${resetAt}, beyond the 5-minute retry cap. Rerun this check after that time.`
      );
    }
    if (
      !Number.isFinite(delay) ||
      !Number.isFinite(elapsed) ||
      elapsed < 0 ||
      delay < 0 ||
      elapsed + delay > MAX_RETRY_WAIT_MS
    ) {
      throw new Error(`${failure} Retry would exceed the 5-minute total cap.`);
    }
    await sleepImpl(delay);
  };

  const requestPage = async (url, options) => {
    let rateLimitAttempts = 0;
    let serverErrorRetried = false;
    while (true) {
      const response = await fetchImpl(url, options);
      if (response.ok) return response;

      const details = await errorDetails(response);
      const failure = describeFailure(response, details);
      const limitKind = rateLimitKind(response, details);
      if (limitKind) {
        rateLimitAttempts += 1;
        if (rateLimitAttempts >= MAX_RATE_LIMIT_ATTEMPTS) {
          throw new Error(
            `${failure} Rate limit persisted after ${MAX_RATE_LIMIT_ATTEMPTS} attempts.`
          );
        }
        await waitToRetry(
          rateLimitDelay(details, rateLimitAttempts, limitKind),
          failure,
          limitKind,
          details
        );
        continue;
      }
      if (response.status >= 500 && !serverErrorRetried) {
        serverErrorRetried = true;
        await waitToRetry(SERVER_ERROR_RETRY_MS, failure);
        continue;
      }
      throw new Error(failure);
    }
  };

  const pullRequests = [];
  for (let page = 1; page <= 100; page += 1) {
    const url = new URL(
      `https://api.github.com/repos/${repository}/pulls`
    );
    url.searchParams.set("state", "open");
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));

    const response = await requestPage(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    const pagePullRequests = await response.json();
    if (!Array.isArray(pagePullRequests)) {
      throw new Error("GitHub's open pull request API response was not an array.");
    }
    pullRequests.push(...pagePullRequests);
    if (pagePullRequests.length < 100) return pullRequests;
  }

  throw new Error("GitHub returned more than 10,000 open pull requests.");
}

function escapeWorkflowCommand(value) {
  return String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

// Dependabot PRs are fully automated dependency bumps, not worktree-based
// mutating work — the active-work claim/isolation protocol doesn't apply.
export function isExemptFromActiveWorkGate(pullRequest) {
  return pullRequest?.user?.login === "dependabot[bot]";
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    console.error("GITHUB_EVENT_PATH is required for pull-request validation.");
    process.exitCode = 2;
    return;
  }

  try {
    const event = JSON.parse(readFileSync(eventPath, "utf8"));
    if (!event.pull_request) {
      throw new Error("The GitHub event does not contain pull_request metadata.");
    }

    if (isExemptFromActiveWorkGate(event.pull_request)) {
      console.log("Active-work gate skipped for dependabot[bot] PR.");
      return;
    }

    const repository =
      process.env.GITHUB_REPOSITORY ?? event.repository?.full_name ?? "";
    const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? "";
    const openPullRequests = await fetchOpenPullRequests({ repository, token });
    const result = validateGitHubClaimGate({
      pullRequestNumber: event.pull_request.number,
      openPullRequests,
      now: new Date(),
    });

    if (!result.valid) {
      for (const error of result.errors) {
        console.error(
          `::error title=Active-work protocol required::${escapeWorkflowCommand(error)}`
        );
      }
      console.error(`Active-work gate failed with ${result.errors.length} error(s).`);
      process.exitCode = 1;
      return;
    }

    console.log(
      `Active-work gate passed for ${result.claimSlug} on PR #${event.pull_request.number} (${result.isolation}).`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `::error title=Active-work gate could not run::${escapeWorkflowCommand(message)}`
    );
    process.exitCode = 2;
  }
}

if (isMainModule(import.meta.url)) {
  await main();
}
