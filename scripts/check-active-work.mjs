/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CLAIM_RENEWAL_WINDOW_MS = 24 * 60 * 60 * 1000;

const ACTIVE_WORK_HEADERS = [
  "claimed at (utc)",
  "slug",
  "scope (files/feature)",
  "session",
];
const CLAIM_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CLAIM_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/;
const SESSION_PATTERN = /^session:[A-Za-z0-9][A-Za-z0-9._-]*$/;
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

function normalizeField(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function isPlaceholder(value) {
  const normalized = normalizeField(value);
  return PLACEHOLDERS.has(normalized) || /^<[^>]+>$/.test(normalized);
}

function parseMarkdownRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function parseClaimTimestamp(value) {
  if (!CLAIM_TIMESTAMP_PATTERN.test(value)) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const canonical = `${parsed.toISOString().slice(0, 16)}Z`;
  return canonical === value ? parsed : null;
}

export function parseActiveWorkTable(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const errors = [];
  const claims = [];
  const headerIndex = lines.findIndex((line) => {
    const cells = parseMarkdownRow(line);
    return (
      cells?.length === ACTIVE_WORK_HEADERS.length &&
      cells.every(
        (cell, index) => normalizeField(cell) === ACTIVE_WORK_HEADERS[index]
      )
    );
  });

  if (headerIndex === -1) {
    return {
      claims,
      errors: ["docs/active-work.md is missing its canonical four-column claim table."],
    };
  }

  const separator = parseMarkdownRow(lines[headerIndex + 1] ?? "");
  if (
    separator?.length !== ACTIVE_WORK_HEADERS.length ||
    !separator.every((cell) => /^:?-{3,}:?$/.test(cell))
  ) {
    return {
      claims,
      errors: ["The active-work claim table has a malformed header separator."],
    };
  }

  for (let index = headerIndex + 2; index < lines.length; index += 1) {
    const line = lines[index];
    // Blank lines are just spacing between claim rows in the file — keep
    // scanning past them. Only a non-blank, non-pipe line (e.g. the start
    // of a new markdown section) marks the end of the claim table.
    if (line.trim() === "") continue;
    if (!line.trim().startsWith("|")) break;

    const cells = parseMarkdownRow(line);
    const lineNumber = index + 1;
    if (cells?.length !== ACTIVE_WORK_HEADERS.length) {
      errors.push(
        `Active-work row ${lineNumber} must contain exactly four pipe-delimited cells.`
      );
      continue;
    }

    const [claimedAt, slug, scope, session] = cells;
    const rowErrors = [];
    const timestamp = parseClaimTimestamp(claimedAt);

    if (!timestamp) {
      rowErrors.push("timestamp must use a real UTC YYYY-MM-DDTHH:mmZ value");
    }
    if (isPlaceholder(slug) || !CLAIM_SLUG_PATTERN.test(slug)) {
      rowErrors.push("slug must be a non-placeholder lowercase kebab-case value");
    }
    if (isPlaceholder(scope)) {
      rowErrors.push("scope must describe the claimed files or feature");
    }
    if (isPlaceholder(session) || !SESSION_PATTERN.test(session)) {
      rowErrors.push("session must use session:<owner> with no whitespace");
    }

    if (rowErrors.length > 0) {
      errors.push(`Active-work row ${lineNumber}: ${rowErrors.join("; ")}.`);
      continue;
    }

    claims.push({ claimedAt, timestamp, slug, scope, session, lineNumber });
  }

  const slugCounts = new Map();
  for (const claim of claims) {
    slugCounts.set(claim.slug, (slugCounts.get(claim.slug) ?? 0) + 1);
  }
  for (const [slug, count] of slugCounts) {
    if (count > 1) {
      errors.push(`Active-work claim slug "${slug}" appears ${count} times; slugs must be unique.`);
    }
  }

  return { claims, errors };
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

export function parsePullRequestMetadata(body) {
  const errors = [];
  const claimField = readUniqueBodyField(body, "Active-work claim");
  const isolationField = readUniqueBodyField(body, "Isolation");

  if (claimField.error) errors.push(claimField.error);
  if (isolationField.error) errors.push(isolationField.error);

  const claimSlug = claimField.value ?? "";
  if (
    claimField.value !== undefined &&
    (isPlaceholder(claimSlug) || !CLAIM_SLUG_PATTERN.test(claimSlug))
  ) {
    errors.push(
      "Active-work claim must be the exact non-placeholder lowercase kebab-case slug from docs/active-work.md."
    );
  }

  const isolationValue = normalizeField(isolationField.value ?? "");
  const isolation = ALLOWED_ISOLATION.get(isolationValue);
  if (isolationField.value !== undefined && !isolation) {
    errors.push(
      'Isolation must be exactly "dedicated worktree" or "isolated hosted checkout".'
    );
  }

  return { claimSlug, isolation, errors };
}

export function validateActiveWorkGate({ body, activeWorkMarkdown, now = new Date() }) {
  const metadata = parsePullRequestMetadata(body ?? "");
  const table = parseActiveWorkTable(activeWorkMarkdown);
  const errors = [...metadata.errors, ...table.errors];
  const currentTime = now instanceof Date ? now : new Date(now);

  if (Number.isNaN(currentTime.getTime())) {
    errors.push("The active-work gate received an invalid current time.");
  }

  const matchingClaims = table.claims.filter(
    ({ slug }) => slug === metadata.claimSlug
  );
  if (metadata.claimSlug && matchingClaims.length === 0) {
    errors.push(
      `Active-work claim "${metadata.claimSlug}" does not match a row in docs/active-work.md.`
    );
  } else if (matchingClaims.length > 1) {
    errors.push(
      `Active-work claim "${metadata.claimSlug}" must match exactly one row in docs/active-work.md.`
    );
  }

  // Freshness is enforced ONLY against this PR's own claim.
  //
  // This loop previously walked every row in the table, which coupled
  // unrelated work together: because the gate reads docs/active-work.md from
  // the PR's branch, one forgotten release elsewhere aged past 24h and then
  // failed EVERY open PR whose branch still carried that row — each of which
  // had to be rebased to recover. A stale row belonging to someone else is
  // not this PR's defect and must not block it.
  //
  // Structural problems (malformed rows, duplicate slugs) are still validated
  // table-wide in parseActiveWorkTable — that is genuinely everyone's problem,
  // since a table that cannot be parsed cannot protect anyone.
  if (!Number.isNaN(currentTime.getTime())) {
    for (const claim of matchingClaims) {
      const age = currentTime.getTime() - claim.timestamp.getTime();
      if (age < 0) {
        errors.push(
          `Active-work claim "${claim.slug}" is future-dated (${claim.claimedAt}).`
        );
      } else if (age > CLAIM_RENEWAL_WINDOW_MS) {
        errors.push(
          `Active-work claim "${claim.slug}" is older than the 24-hour renewal window (${claim.claimedAt}). Renew it by updating the timestamp on your row in docs/active-work.md.`
        );
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    claim: matchingClaims.length === 1 ? matchingClaims[0] : null,
    claimSlug: metadata.claimSlug,
    isolation: metadata.isolation,
  };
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

function main() {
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

    const activeWorkMarkdown = readFileSync(
      resolve(process.cwd(), "docs/active-work.md"),
      "utf8"
    );
    const result = validateActiveWorkGate({
      body: event.pull_request.body ?? "",
      activeWorkMarkdown,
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
      `Active-work gate passed for ${result.claimSlug} (${result.isolation}).`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `::error title=Active-work gate could not run::${escapeWorkflowCommand(message)}`
    );
    process.exitCode = 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
