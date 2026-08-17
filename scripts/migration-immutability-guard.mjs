#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Migration immutability guard (#1354).
 *
 * Doctrine: once ANY head of a PR has deployed a migration to a shared
 * environment (preview/nonprod counts), that migration file is immutable —
 * corrections are append-only follow-up migrations.
 *
 * Detection basis (proxy — stated explicitly): git alone cannot tell which PR
 * heads were actually built or deployed. The practical proxy is: any file
 * under prisma/migrations/ that already existed (present at the PR base, or
 * added earlier in this PR's own commit range) and is later modified or
 * deleted in-place within the same PR. That is what this sensor flags.
 *
 * Advisory first: default mode WARNs and exits 0. The single CI control is
 * MIGRATION_IMMUTABILITY_ENFORCE=1 (uncomment in the workflow). --enforce
 * always wins; --advisory cannot defeat an enforce signal (see
 * resolveEnforceMode).
 *
 * Escape hatch (matches Test-integrity annotation shape):
 *   - Migration-edit: intentional #<issue>
 * in the PR body (visible text only; HTML comments are stripped).
 *
 * Pure detection takes structured {commit, file, changeType} entries so unit
 * tests need no live git repo. The CLI wrapper shells out to git log to build
 * that input in CI.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** PR-body marker label (same list style as Test-integrity / New-spec). */
export const MIGRATION_EDIT_MARKER = "Migration-edit";

/** Env var that flips advisory → enforcing when truthy. */
export const ENFORCE_ENV = "MIGRATION_IMMUTABILITY_ENFORCE";

const ISSUE_SHORTHAND = /^#([1-9]\d*)$/;
const CHANGE_TYPES = new Set(["A", "M", "D", "R", "C", "T"]);

/**
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
export function isEnforceEnabled(value) {
  if (value == null) return false;
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  return (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  );
}

/**
 * Resolve advisory vs enforcing from flags + env.
 *
 * Precedence (do not invert — a later --advisory must not silently
 * defeat the env-var flip that turns this sensor on in CI):
 *   1. --enforce always wins (explicit fail-closed).
 *   2. MIGRATION_IMMUTABILITY_ENFORCE truthy enables enforcement.
 *      This is the intended single CI control.
 *   3. --advisory forces advisory only when neither (1) nor (2) is set.
 *   4. Default is advisory.
 *
 * @param {{
 *   enforceFlag?: boolean,
 *   advisoryFlag?: boolean,
 *   envValue?: string | boolean | null,
 * }} [input]
 * @returns {boolean} true = enforcing (exit 1 on unsuppressed hits)
 */
export function resolveEnforceMode({
  enforceFlag = false,
  advisoryFlag = false,
  envValue,
} = {}) {
  if (enforceFlag) return true;
  if (isEnforceEnabled(envValue)) return true;
  // --advisory cannot reach here as an override of an enforce signal.
  // With no enforce signal, default and --advisory are both advisory.
  if (advisoryFlag) return false;
  return false;
}

/**
 * History-based applicability: true when the PR commit range produced any
 * tracked prisma/migrations/<dir>/… events. Never consults the end-state
 * tree — add-then-delete (net-zero final tree) must still evaluate.
 *
 * The workflow used to skip via `git diff --quiet base...HEAD -- prisma/migrations/`,
 * which answers "did the final tree change?" and is exactly the bypass this
 * function exists to close. The YAML step is now dumb (always invokes the
 * CLI); the CLI always evaluates collected history. This predicate is the
 * testable form of "should this history be examined?"
 *
 * @param {Array<{
 *   file?: string,
 *   newFile?: string | null,
 *   changeType?: string,
 * }>} changes
 * @returns {boolean}
 */
export function shouldEvaluateMigrationImmutability(changes) {
  for (const entry of changes ?? []) {
    if (!entry || typeof entry !== "object") continue;
    const file =
      typeof entry.file === "string" ? entry.file.replace(/\\/g, "/") : "";
    if (isTrackedMigrationPath(file)) return true;
    const newFile =
      typeof entry.newFile === "string"
        ? entry.newFile.replace(/\\/g, "/")
        : "";
    if (isTrackedMigrationPath(newFile)) return true;
  }
  return false;
}

/**
 * True for paths inside a migration directory (not migration_lock.toml).
 *
 * @param {string} file
 * @returns {boolean}
 */
export function isTrackedMigrationPath(file) {
  if (typeof file !== "string" || file.length === 0) return false;
  const p = file.replace(/\\/g, "/");
  if (!p.startsWith("prisma/migrations/")) return false;
  if (p === "prisma/migrations/migration_lock.toml") return false;
  // Require a migration directory segment: prisma/migrations/<dir>/...
  const rest = p.slice("prisma/migrations/".length);
  return rest.includes("/");
}

/**
 * Normalize a git name-status change type to A|M|D|R|C|T.
 *
 * @param {string} raw
 * @returns {string | null}
 */
export function normalizeChangeType(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const letter = raw.trim().charAt(0).toUpperCase();
  return CHANGE_TYPES.has(letter) ? letter : null;
}

/**
 * Find in-place edits/deletes of migration files within a PR commit range.
 *
 * Input `changes` must be chronological (oldest commit first). Each entry:
 *   { commit: string, file: string, changeType: 'A'|'M'|'D'|'R'|..., newFile?: string }
 *
 * A file is flagged when it is Modified, Deleted, or Renamed-away in a commit
 * AFTER it first existed — either because it was Added earlier in the PR, or
 * because it was never Added in the PR (pre-existing at base).
 *
 * @param {Array<{
 *   commit: string,
 *   file: string,
 *   changeType: string,
 *   newFile?: string | null,
 * }>} changes
 * @returns {Array<{
 *   file: string,
 *   changeType: string,
 *   firstSeenCommit: string | null,
 *   violationCommit: string,
 *   reason: 'edited-after-add' | 'pre-existing-edit',
 *   newFile?: string | null,
 * }>}
 */
export function findInPlaceMigrationEdits(changes) {
  /** @type {Map<string, string>} path → commit that first Added it in this range */
  const firstAdded = new Map();
  /** @type {ReturnType<typeof findInPlaceMigrationEdits>} */
  const violations = [];

  for (const entry of changes ?? []) {
    if (!entry || typeof entry !== "object") continue;
    const changeType = normalizeChangeType(entry.changeType);
    if (!changeType) continue;

    const file =
      typeof entry.file === "string" ? entry.file.replace(/\\/g, "/") : "";
    if (!isTrackedMigrationPath(file)) continue;

    const commit = typeof entry.commit === "string" ? entry.commit : "";

    if (changeType === "A" || changeType === "C") {
      // First add in this range records introduction; later A after D re-introduces.
      firstAdded.set(file, commit);
      continue;
    }

    if (changeType === "M" || changeType === "T") {
      const first = firstAdded.get(file);
      if (first === undefined) {
        // Never added in this PR range → existed at base (or earlier history).
        violations.push({
          file,
          changeType,
          firstSeenCommit: null,
          violationCommit: commit,
          reason: "pre-existing-edit",
        });
      } else if (first !== commit) {
        // Added in an earlier commit of this PR, then edited in place.
        violations.push({
          file,
          changeType,
          firstSeenCommit: first,
          violationCommit: commit,
          reason: "edited-after-add",
        });
      }
      // first === commit is unreachable for normal git name-status (one status
      // per path per commit); if it appeared, treat as non-violation.
      continue;
    }

    if (changeType === "D") {
      const first = firstAdded.get(file);
      if (first === undefined) {
        violations.push({
          file,
          changeType,
          firstSeenCommit: null,
          violationCommit: commit,
          reason: "pre-existing-edit",
        });
      } else if (first !== commit) {
        violations.push({
          file,
          changeType,
          firstSeenCommit: first,
          violationCommit: commit,
          reason: "edited-after-add",
        });
      }
      firstAdded.delete(file);
      continue;
    }

    if (changeType === "R") {
      const newFile =
        typeof entry.newFile === "string"
          ? entry.newFile.replace(/\\/g, "/")
          : null;
      const first = firstAdded.get(file);
      if (first === undefined) {
        violations.push({
          file,
          changeType,
          firstSeenCommit: null,
          violationCommit: commit,
          reason: "pre-existing-edit",
          newFile,
        });
      } else if (first !== commit) {
        violations.push({
          file,
          changeType,
          firstSeenCommit: first,
          violationCommit: commit,
          reason: "edited-after-add",
          newFile,
        });
      }
      firstAdded.delete(file);
      if (newFile && isTrackedMigrationPath(newFile)) {
        firstAdded.set(newFile, commit);
      }
    }
  }

  return violations;
}

/**
 * Strip HTML comments so markers inside <!-- ... --> do not count
 * (same rule as agent-quality-sensors-lib markerLines).
 *
 * @param {string} body
 * @returns {string}
 */
function visiblePrBody(body) {
  return String(body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
}

/**
 * Collect "- Label: value" lines from visible PR body text.
 *
 * @param {string} body
 * @param {string} label
 * @returns {string[]}
 */
export function markerLines(body, label) {
  const visible = visiblePrBody(body);
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^\\s*-\\s+${escaped}:\\s*(.*?)\\s*$`, "gim");
  return [...visible.matchAll(pattern)].map((match) => match[1].trim());
}

/**
 * Exact issue reference: "#123" or full repo issue URL.
 *
 * @param {string} value
 * @param {string} [repository]
 * @returns {string | null}
 */
function exactIssueReference(value, repository = "") {
  const shorthand = value.match(ISSUE_SHORTHAND);
  if (shorthand) return `#${shorthand[1]}`;

  if (repository) {
    const escapedRepository = repository.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&",
    );
    const repositoryIssue = value.match(
      new RegExp(
        `^https://github\\.com/${escapedRepository}/issues/([1-9]\\d*)/?$`,
        "i",
      ),
    );
    if (repositoryIssue) return `#${repositoryIssue[1]}`;
  }

  return null;
}

/**
 * Parse `- Migration-edit: intentional #<issue>` from PR body.
 * Shape matches Test-integrity intentional markers (agent-quality-sensors).
 *
 * @param {string} [body]
 * @param {string} [repository]
 * @returns {{
 *   present: boolean,
 *   valid: boolean,
 *   issue: string | null,
 *   value: string,
 *   error?: string,
 * }}
 */
export function parseMigrationEditAnnotation(body = "", repository = "") {
  const values = markerLines(body, MIGRATION_EDIT_MARKER);
  if (values.length === 0) {
    return { present: false, valid: false, issue: null, value: "" };
  }
  if (values.length > 1) {
    return {
      present: true,
      valid: false,
      issue: null,
      value: values.join(" | "),
      error: `PR body must contain at most one "- ${MIGRATION_EDIT_MARKER}:" marker.`,
    };
  }

  const [value] = values;
  const intentionalMatch = value.match(/^intentional\s+(.+)$/i);
  const issue = exactIssueReference(
    intentionalMatch?.[1]?.trim() ?? "",
    repository,
  );
  if (!issue) {
    return {
      present: true,
      valid: false,
      issue: null,
      value,
      error: `"- ${MIGRATION_EDIT_MARKER}:" must exactly match "intentional #123" or "intentional <repository issue URL>".`,
    };
  }

  return { present: true, valid: true, issue, value };
}

/**
 * Also accept a commit-trailer form `Migration-edit: intentional #123`
 * (no leading dash) when scanning commit messages.
 *
 * @param {string} message
 * @param {string} [repository]
 * @returns {{ present: boolean, valid: boolean, issue: string | null, value: string, error?: string }}
 */
export function parseMigrationEditTrailer(message = "", repository = "") {
  const lines = String(message).replace(/\r\n/g, "\n").split("\n");
  const hits = [];
  for (const line of lines) {
    const match = line.match(
      new RegExp(`^\\s*${MIGRATION_EDIT_MARKER}:\\s*(.+)\\s*$`, "i"),
    );
    if (match) hits.push(match[1].trim());
  }
  if (hits.length === 0) {
    return { present: false, valid: false, issue: null, value: "" };
  }
  // Reuse body parser by synthesizing a list-style line for the first hit.
  return parseMigrationEditAnnotation(
    `- ${MIGRATION_EDIT_MARKER}: ${hits[0]}`,
    repository,
  );
}

/**
 * Evaluate immutability over structured changes + optional annotation.
 *
 * @param {{
 *   changes: Array<{ commit: string, file: string, changeType: string, newFile?: string | null }>,
 *   prBody?: string,
 *   repository?: string,
 *   commitMessages?: string[],
 * }} input
 * @returns {{
 *   ok: boolean,
 *   violations: ReturnType<typeof findInPlaceMigrationEdits>,
 *   annotation: ReturnType<typeof parseMigrationEditAnnotation>,
 *   suppressed: boolean,
 * }}
 */
export function evaluateMigrationImmutability({
  changes,
  prBody = "",
  repository = "",
  commitMessages = [],
}) {
  const violations = findInPlaceMigrationEdits(changes);
  let annotation = parseMigrationEditAnnotation(prBody, repository);

  if (!annotation.valid && Array.isArray(commitMessages)) {
    for (const message of commitMessages) {
      const trailer = parseMigrationEditTrailer(message, repository);
      if (trailer.valid) {
        annotation = trailer;
        break;
      }
      if (trailer.present && !annotation.present) {
        annotation = trailer;
      }
    }
  }

  const suppressed = violations.length > 0 && annotation.valid;
  return {
    ok: violations.length === 0 || suppressed,
    violations,
    annotation,
    suppressed,
  };
}

/**
 * Human-readable lines for CI (caller prefixes ::warning:: / ::error::).
 *
 * @param {ReturnType<typeof evaluateMigrationImmutability>} result
 * @returns {string[]}
 */
export function formatMigrationImmutabilityMessages(result) {
  const lines = [];
  if (result.violations.length === 0) {
    lines.push(
      "Migration immutability: no in-place edits or deletes of migration files in this PR range.",
    );
    return lines;
  }

  for (const v of result.violations) {
    const shortCommit = v.violationCommit
      ? v.violationCommit.slice(0, 12)
      : "(unknown)";
    if (v.reason === "edited-after-add") {
      const first = v.firstSeenCommit
        ? v.firstSeenCommit.slice(0, 12)
        : "(unknown)";
      lines.push(
        `In-place ${describeChange(v.changeType)} of "${v.file}" at ${shortCommit} ` +
          `(file was first added in this PR at ${first}). ` +
          `Once any PR head may have deployed a migration, edit it only via a new follow-up migration.`,
      );
    } else {
      lines.push(
        `In-place ${describeChange(v.changeType)} of pre-existing migration "${v.file}" at ${shortCommit}. ` +
          `Migrations that already exist on the base branch (and may already be applied) are immutable; add a forward migration instead.`,
      );
    }
  }

  if (result.suppressed && result.annotation.valid) {
    lines.push(
      `Suppressed by intentional annotation: - ${MIGRATION_EDIT_MARKER}: intentional ${result.annotation.issue} ` +
        `(never-deployed draft escape hatch; still recorded for audit).`,
    );
  } else if (result.annotation.present && !result.annotation.valid) {
    lines.push(
      `Annotation present but invalid: ${result.annotation.error ?? result.annotation.value}`,
    );
  } else {
    lines.push(
      `To suppress for a never-deployed draft, add to the PR body: ` +
        `- ${MIGRATION_EDIT_MARKER}: intentional #<issue>`,
    );
  }

  return lines;
}

/**
 * @param {string} changeType
 * @returns {string}
 */
function describeChange(changeType) {
  switch (changeType) {
    case "D":
      return "delete";
    case "R":
      return "rename";
    case "T":
      return "type-change";
    default:
      return "modify";
  }
}

/**
 * Parse `git log --name-status` output (with --format='%H') into change entries.
 * Expects commits oldest-first (--reverse).
 *
 * @param {string} logOutput
 * @returns {Array<{ commit: string, file: string, changeType: string, newFile?: string | null }>}
 */
export function parseGitNameStatusLog(logOutput) {
  const lines = String(logOutput ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  /** @type {ReturnType<typeof parseGitNameStatusLog>} */
  const changes = [];
  let currentCommit = "";

  for (const rawLine of lines) {
    const line = rawLine; // keep tabs
    if (line.trim() === "") continue;

    // Commit SHA line from --format=%H (40 or 64 hex chars alone).
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(line.trim())) {
      currentCommit = line.trim();
      continue;
    }

    if (!currentCommit) continue;

    // name-status: "M\tpath", "A\tpath", "D\tpath", "R100\told\tnew"
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const changeType = normalizeChangeType(parts[0]);
    if (!changeType) continue;

    if (changeType === "R" || changeType === "C") {
      const file = parts[1]?.trim() ?? "";
      const newFile = parts[2]?.trim() ?? null;
      if (file) {
        changes.push({
          commit: currentCommit,
          file,
          changeType,
          newFile,
        });
      }
    } else {
      const file = parts[1]?.trim() ?? "";
      if (file) {
        changes.push({
          commit: currentCommit,
          file,
          changeType,
        });
      }
    }
  }

  return changes;
}

/**
 * Collect structured migration changes for base..head via git log.
 *
 * @param {{
 *   base: string,
 *   head?: string,
 *   execFileSyncImpl?: typeof execFileSync,
 * }} options
 * @returns {{
 *   changes: ReturnType<typeof parseGitNameStatusLog>,
 *   commitMessages: string[],
 *   range: string,
 * }}
 */
export function collectMigrationChangesFromGit({
  base,
  head = "HEAD",
  execFileSyncImpl = execFileSync,
}) {
  if (!base || typeof base !== "string") {
    throw new Error("collectMigrationChangesFromGit requires a base SHA/ref.");
  }

  const range = `${base}..${head}`;

  // Full name-status history for migration paths. --reverse = oldest first so
  // "after first add" detection is correct. fetch-depth: 0 in the workflow
  // supplies enough history; if the range is empty, changes stay [].
  const logOutput = execFileSyncImpl(
    "git",
    [
      "log",
      "--reverse",
      "--format=%H",
      "--name-status",
      "--diff-filter=AMDRCT",
      range,
      "--",
      "prisma/migrations/",
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );

  const changes = parseGitNameStatusLog(logOutput);

  // Commit messages for optional Migration-edit trailer escape hatch.
  let commitMessages = [];
  try {
    const messagesOut = execFileSyncImpl(
      "git",
      ["log", "--reverse", "--format=%B%x00", range],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    commitMessages = messagesOut.split("\0").map((m) => m.trim()).filter(Boolean);
  } catch {
    commitMessages = [];
  }

  return { changes, commitMessages, range };
}

/**
 * Read pull_request.body from GITHUB_EVENT_PATH when present.
 *
 * @param {string | undefined} eventPath
 * @returns {{ body: string, repository: string }}
 */
export function readPrContextFromEvent(eventPath) {
  if (!eventPath) return { body: "", repository: "" };
  try {
    const event = JSON.parse(readFileSync(eventPath, "utf8"));
    const body =
      typeof event?.pull_request?.body === "string"
        ? event.pull_request.body
        : "";
    const repository =
      typeof event?.repository?.full_name === "string"
        ? event.repository.full_name
        : "";
    return { body, repository };
  } catch {
    return { body: "", repository: "" };
  }
}

/**
 * Escape for GitHub Actions workflow command values.
 *
 * @param {string} value
 * @returns {string}
 */
function escapeWorkflowCommand(value) {
  return String(value)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

/**
 * CLI entry: build git input, evaluate, print, exit.
 *
 * Always evaluates collected history — do not skip on an end-state tree
 * comparison (add-then-delete is net-zero in the final tree and is exactly
 * the pattern this sensor flags).
 *
 * @param {string[]} argv
 * @param {{ [key: string]: string | undefined }} [env]
 * @param {{
 *   collectMigrationChangesFromGit?: typeof collectMigrationChangesFromGit,
 * }} [hooks] test-only injection; production omits this.
 * @returns {number} exit code
 */
export function runCli(
  argv = process.argv.slice(2),
  env = process.env,
  hooks = {},
) {
  const args = [...argv];
  let base = "";
  let head = "HEAD";
  let bodyFile = "";
  let prBody = "";
  let enforceFlag = false;
  let advisoryFlag = false;
  let repository = env.GITHUB_REPOSITORY ?? "";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--base") {
      base = args[++i] ?? "";
    } else if (arg === "--head") {
      head = args[++i] ?? "HEAD";
    } else if (arg === "--body-file") {
      bodyFile = args[++i] ?? "";
    } else if (arg === "--body") {
      prBody = args[++i] ?? "";
    } else if (arg === "--repository") {
      repository = args[++i] ?? "";
    } else if (arg === "--enforce") {
      enforceFlag = true;
    } else if (arg === "--advisory") {
      advisoryFlag = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node scripts/migration-immutability-guard.mjs --base <sha> [options]

Options:
  --base <sha>         Merge-base / PR base SHA (required)
  --head <ref>         Tip ref (default HEAD)
  --body-file <path>   PR body file
  --body <text>        PR body text
  --repository <slug>  owner/repo for issue URL validation
  --enforce            Fail (exit 1) on unsuppressed violations (wins over env and --advisory)
  --advisory           Warn only; ignored when --enforce or ${ENFORCE_ENV} is set

Env:
  ${ENFORCE_ENV}=1     Enforce (the intended single CI control). Default is advisory.
  GITHUB_EVENT_PATH    Read pull_request.body when --body* omitted
  GITHUB_REPOSITORY    Default repository slug

Precedence: --enforce > ${ENFORCE_ENV} > --advisory > default advisory.
`);
      return 0;
    } else {
      console.error(`Unknown argument: ${arg}`);
      return 2;
    }
  }

  const enforce = resolveEnforceMode({
    enforceFlag,
    advisoryFlag,
    envValue: env[ENFORCE_ENV],
  });

  if (!base) {
    console.error("migration-immutability-guard: --base <sha> is required.");
    return 2;
  }

  if (!prBody && bodyFile) {
    prBody = readFileSync(bodyFile, "utf8");
  }
  if (!prBody) {
    const fromEvent = readPrContextFromEvent(env.GITHUB_EVENT_PATH);
    if (!prBody) prBody = fromEvent.body;
    if (!repository) repository = fromEvent.repository;
  }

  const collect =
    hooks.collectMigrationChangesFromGit ?? collectMigrationChangesFromGit;

  let collected;
  try {
    collected = collect({ base, head });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `migration-immutability-guard: failed to read git history for ${base}..${head}: ${message}`,
    );
    // Advisory-first: history plumbing failures should not red the PR unless enforcing.
    if (enforce) return 1;
    console.log(
      "migration-immutability-guard: treating git history failure as advisory skip (exit 0).",
    );
    return 0;
  }

  const result = evaluateMigrationImmutability({
    changes: collected.changes,
    prBody,
    repository,
    commitMessages: collected.commitMessages,
  });

  const messages = formatMigrationImmutabilityMessages(result);
  const mode = enforce ? "enforcing" : "advisory";

  console.log(
    `Migration immutability (${mode}): range ${collected.range}; ` +
      `tracked change events=${collected.changes.length}; ` +
      `violations=${result.violations.length}; suppressed=${result.suppressed}`,
  );

  if (result.violations.length === 0) {
    for (const line of messages) console.log(line);
    return 0;
  }

  for (const line of messages) {
    if (result.ok) {
      // Suppressed or advisory-only path still surfaces the finding.
      console.log(`::warning::${escapeWorkflowCommand(line)}`);
    } else if (enforce) {
      console.error(`::error::${escapeWorkflowCommand(line)}`);
    } else {
      console.log(`::warning::${escapeWorkflowCommand(line)}`);
    }
  }

  if (!result.ok && enforce) {
    console.error(
      `Migration immutability ENFORCING: ${result.violations.length} in-place migration edit(s).`,
    );
    return 1;
  }

  if (!result.ok) {
    console.log(
      `Migration immutability ADVISORY: ${result.violations.length} in-place migration edit(s) (exit 0). ` +
        `Set ${ENFORCE_ENV}=1 or pass --enforce to fail the check.`,
    );
  } else if (result.suppressed) {
    console.log(
      `Migration immutability: violations suppressed by - ${MIGRATION_EDIT_MARKER}: intentional ${result.annotation.issue}.`,
    );
  }

  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = runCli();
}
