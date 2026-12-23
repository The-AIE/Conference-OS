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
const MAX_PRIMARY_RESET_HORIZON_MS = 24 * 60 * 60 * 1000;
const MAX_PAGE_RETRY_WAIT_MS = 5 * 60 * 1000;
const MAX_PAGE_REQUEST_ATTEMPTS = 3;
const SECONDARY_RATE_LIMIT_RETRY_MS = 60 * 1000;
const SERVER_ERROR_RETRY_MS = 1000;

function resetGuidance(classification) {
  if (
    classification.kind !== "primary" ||
    !Number.isFinite(classification.resetAt)
  ) {
    return "";
  }
  return (
    ` GitHub API primary rate limit resets at ${new Date(classification.resetAt).toISOString()}.` +
    " Re-run after that time."
  );
}

function terminalMessage(classification, reason = "") {
  const response = classification.response;
  const details = classification.details;
  const failure =
    `GitHub open pull request API request failed (${response.status} ${response.statusText}); ` +
    `x-ratelimit-remaining=${details.remaining ?? "not provided"}; ` +
    `x-ratelimit-reset=${details.reset ?? "not provided"}; ` +
    `retry-after=${details.retryAfter ?? "not provided"}; ` +
    `message=${JSON.stringify(details.message ?? "not provided")}.`;
  return `${failure}${reason ? ` ${reason}` : ""}${resetGuidance(classification)}`;
}

function parsedResetAt(details) {
  if (typeof details.reset !== "string") return null;
  const reset = details.reset.trim();
  if (!/^\d+$/.test(reset)) return null;
  const seconds = Number(reset);
  const resetAt = seconds * 1000;
  return seconds > 0 && Number.isSafeInteger(resetAt) ? resetAt : null;
}

function isResetInRange(resetAt, nowMs) {
  return (
    Number.isFinite(resetAt) &&
    resetAt > nowMs &&
    resetAt - nowMs <= MAX_PRIMARY_RESET_HORIZON_MS
  );
}

/** Classify a normalized response without reading clocks or mutating retry state. */
export function classify(response) {
  if (response.ok) return { kind: "success", response: response.original };

  const common = {
    response,
    details: response.details,
    resetAt: parsedResetAt(response.details),
  };
  const isRateLimitStatus = response.status === 403 || response.status === 429;
  if (isRateLimitStatus && response.details.retryAfter !== null) {
    const seconds = Number(response.details.retryAfter);
    return {
      kind: "retry-after",
      waitMs: Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Number.NaN,
      ...common,
    };
  }
  if (isRateLimitStatus && response.details.remaining === "0") {
    return { kind: "primary", ...common };
  }
  if (
    isRateLimitStatus &&
    (response.status === 429 ||
      /secondary rate limit|abuse detection/i.test(response.details.message ?? ""))
  ) {
    return { kind: "secondary", ...common };
  }
  if (response.status >= 500) {
    return { kind: "server-error", ...common };
  }
  return { kind: "fatal", ...common };
}

/** Advance one response through the per-page retry state machine. */
export function next(state, classification) {
  if (classification.kind === "success") {
    return { action: "return", response: classification.response, state };
  }
  if (classification.kind === "fatal") {
    return { action: "fail", message: terminalMessage(classification), state };
  }

  const retriesUsed =
    state.rateLimitRetries + Number(state.serverErrorRetried);
  if (classification.kind === "server-error") {
    if (state.serverErrorRetried) {
      return {
        action: "fail",
        message: terminalMessage(
          classification,
          "Only one server-error retry is allowed per page request."
        ),
        state,
      };
    }
    if (retriesUsed >= MAX_PAGE_REQUEST_ATTEMPTS - 1) {
      return {
        action: "fail",
        message: terminalMessage(
          classification,
          `Retryable failure persisted through the ${MAX_PAGE_REQUEST_ATTEMPTS}-request page attempt budget.`
        ),
        state,
      };
    }
    if (state.waitedMs + SERVER_ERROR_RETRY_MS > MAX_PAGE_RETRY_WAIT_MS) {
      return {
        action: "fail",
        message: terminalMessage(
          classification,
          "Retry would exceed the 5-minute page wait budget."
        ),
        state,
      };
    }
    return {
      action: "wait",
      waitMs: SERVER_ERROR_RETRY_MS,
      state: {
        ...state,
        serverErrorRetried: true,
        waitedMs: state.waitedMs + SERVER_ERROR_RETRY_MS,
      },
    };
  }

  if (
    classification.kind === "primary" &&
    !isResetInRange(classification.resetAt, state.nowMs)
  ) {
    return {
      action: "fail",
      message: terminalMessage(
        { ...classification, resetAt: null },
        "GitHub API primary rate limit is exhausted, but the x-ratelimit-reset header is missing or invalid; it must be one Unix timestamp in the future and no more than 24 hours away. Re-run after the quota resets."
      ),
      state,
    };
  }

  if (retriesUsed >= MAX_PAGE_REQUEST_ATTEMPTS - 1) {
    return {
      action: "fail",
      message: terminalMessage(
        classification,
        `Rate limit persisted through the ${MAX_PAGE_REQUEST_ATTEMPTS}-request page attempt budget.`
      ),
      state,
    };
  }

  let waitMs;
  if (classification.kind === "retry-after") {
    waitMs = classification.waitMs;
  } else if (classification.kind === "primary") {
    waitMs = classification.resetAt - state.nowMs;
  } else {
    waitMs =
      SECONDARY_RATE_LIMIT_RETRY_MS * 2 ** state.secondaryBackoffStep;
  }

  if (
    !Number.isFinite(waitMs) ||
    waitMs < 0 ||
    state.waitedMs + waitMs > MAX_PAGE_RETRY_WAIT_MS
  ) {
    return {
      action: "fail",
      message: terminalMessage(
        classification,
        "Retry would exceed the 5-minute page wait budget."
      ),
      state,
    };
  }

  return {
    action: "wait",
    waitMs,
    state: {
      ...state,
      rateLimitRetries: state.rateLimitRetries + 1,
      secondaryBackoffStep:
        state.secondaryBackoffStep + Number(classification.kind === "secondary"),
      waitedMs: state.waitedMs + waitMs,
    },
  };
}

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

  if (!Number.isFinite(Number(nowImpl()))) {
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
  const requestPage = async (url, options) => {
    /*
PAGE RETRY STATE TABLE
| Sequence | Exact waits | Outcome |
| --- | --- | --- |
| 200 | none | success |
| 503, 200 | 1 s | success |
| 503, 503 | 1 s | fail: one 5xx retry |
| 503, secondary, 200 | 1 s; 60 s | success |
| secondary, secondary, 200 | 60 s; 120 s | success |
| Retry-After: 2, 200 | 2 s | success |
| Retry-After: 301 | none | fail: wait cap without reset guidance |
| primary reset header missing | none | fail: invalid reset header |
| primary reset header empty | none | fail: invalid reset header |
| primary reset header nonnumeric | none | fail: invalid reset header |
| primary reset header zero | none | fail: invalid reset header |
| primary reset header negative | none | fail: invalid reset header |
| primary reset header in the past | none | fail: invalid reset header |
| primary reset header beyond 24 h | none | fail: invalid reset header |
| primary reset header with whitespace, 200 | 60 s | success |
| primary reset header with multiple values | none | fail: invalid reset header |
| primary reset +60 s, 200 | 60 s | success |
| primary reset +361 s | none | fail: wait cap + reset guidance |
| secondary, secondary, primary exhausted | 60 s; 120 s | fail: request cap + reset guidance |
| secondary, secondary, primary reset empty | 60 s; 120 s | fail: invalid reset header |
| 403 without rate-limit evidence | none | fail immediately |
| 401 with rate-limit headers | none | fail immediately without reset guidance |
| 404 | none | fail immediately |
| 503, Retry-After: 0, secondary | 1 s; 0 s | fail: shared request cap |
| Retry-After: 300, 503 | 300 s | fail: shared wait cap |
END PAGE RETRY STATE TABLE
    */
    let state = {
      rateLimitRetries: 0,
      secondaryBackoffStep: 0,
      serverErrorRetried: false,
      waitedMs: 0,
      nowMs: Number(nowImpl()),
    };
    while (true) {
      const response = await fetchImpl(url, options);
      const details = response.ok ? null : await errorDetails(response);
      const classification = classify({
        original: response,
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        details,
      });
      const transition = next(
        { ...state, nowMs: Number(nowImpl()) },
        classification
      );
      state = transition.state;
      if (transition.action === "return") return transition.response;
      if (transition.action === "fail") throw new Error(transition.message);
      await sleepImpl(transition.waitMs);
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
