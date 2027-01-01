/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { treeModeIndex } from "./pr-review-carryover.mjs";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Static data, never executed: the inventory is parsed as JSON so a later edit to
// it cannot run code inside the review-evidence or merge-on-green jobs.
const WORKFLOW_INVOKED_SCRIPTS = readWorkflowInvokedScripts();
function readWorkflowInvokedScripts() {
  const parsed = JSON.parse(
    readFileSync(new URL("./pr-risk-workflow-scripts.json", import.meta.url), "utf8")
  );
  if (!Array.isArray(parsed) || !parsed.every((file) => typeof file === "string")) {
    throw new Error("scripts/pr-risk-workflow-scripts.json must be an array of paths");
  }
  return Object.freeze(parsed);
}

const execFileAsync = promisify(execFile);
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;

// The control plane that decides what may merge and on whose evidence. A change
// here can weaken every later gate, including the unattended merge authority
// itself, so it never travels the routine lane.
const TIER_C_CONTROL_FILES = new Set([
  // The operating contract and its machine-readable gate twin are control
  // plane themselves (#1455): AGENTS.md states the merge rules this
  // classifier enforces, and .agents/gate.json is the green-gate definition
  // agents execute. A PR editing either could rewrite the rules it is
  // classified under, so both are named on the Owner list and never travel
  // the routine lane.
  "AGENTS.md",
  ".agents/gate.json",
  ".github/review-evidence-trust.json",
  ".github/workflows/merge-on-green.yml",
  ".github/workflows/pr-review-evidence.yml",
  "scripts/merge-on-green.mjs",
  "scripts/pr-review-evidence.mjs",
  "scripts/pr-risk-classifier.mjs",
]);
// Agent rule files anywhere in the tree, and the vendor agent-config roots.
// They instruct agents, so a change to them is control plane (owner-required).
const AGENT_RULE_FILE_NAMES = new Set(["agents.md", "claude.md"]);
const AGENT_RULE_ROOTS = [".grok/", ".codex/"];
// Delegated control-plane (Mark, 2026-08-24): peripheral triage/carryover that
// SCHEDULES or ANNOTATES but does not decide gating, merging, or who is a trusted
// reviewer. These ride an independent cross-vendor review (owner sees the diff at
// merge) instead of owner-attest-only. Narrowing this vs the hard-gate set above is
// itself an owner-attested change.
const TIER_C_DELEGATED_CONTROL_FILES = new Set([
  ".github/workflows/dependabot-risk-triage.yml",
  ".github/workflows/pr-risk-triage.yml",
  "scripts/pr-review-carryover.mjs",
  "scripts/pr-risk-workflow-scripts.json",
  "scripts/pr-risk-workflow-scripts.test.mjs",
]);
// Every workflow, every local action a workflow can call, and every script a
// workflow runs. They execute with the repository's tokens and secrets, so none
// of them travels the routine lane. They are delegated, not owner-only: a file
// already named on the Owner list above stays there, because the stronger gate
// wins. The script list is derived from the workflow files and held to them by
// scripts/pr-risk-workflow-scripts.test.mjs.
const WORKFLOW_CONTROL_ROOTS = [".github/workflows/", ".github/actions/"];
const WORKFLOW_INVOKED_SCRIPT_FILES = new Set(WORKFLOW_INVOKED_SCRIPTS);
// Files the owner merges by hand (#953): everything on the control list above,
// every workflow and local action, and the rest of the review machinery and
// its written rule. `merge-on-green` never merges a head that touches one.
const OWNER_MERGE_FILES = new Set([
  "docs/runbooks/risk-based-development.md",
  "scripts/pr-review-carryover.mjs",
]);
const SCHEMA_GATE_LABEL = "owner-gate-schema";
const TIER_C_GATE_LABEL = "owner-gate-tierc";
const OWNER_REQUIRED_GATE_LABEL = "owner-gate-sensitive";
const MAJOR_BUMP_GATE_LABEL = "owner-gate-major-bump";

// Owner gate carve-outs (Mark, 2026-10-05): the owner is required ONLY for
//   (a) agent rule and control-plane files (AGENTS.md, CLAUDE.md, .grok/,
//       .codex/, .agents/gate.json, the trust file, and the merge-on-green,
//       review-evidence, and classifier scripts and workflows),
//   (b) secrets, Stripe, billing, checkout, payments, and api-key paths, and
//   (c) schema and migration changes (prisma/schema.prisma, prisma/migrations/,
//       or the owner-gate-schema label).
// Every other Tier-C change, including the label-only owner-gate-tierc case and
// major-version bumps, is delegated: an independent trusted provider with the
// tier-c-delegated capability authorizes it and merge-on-green may land it.
//
// Tier C splits into two reasons that carry different authorization rules
// (docs/runbooks/merge-cadence.md "Tier C fast path"):
//
//   - DELEGATED — auth, consent, security, and ESP surfaces. Their manual gate
//     is authorized by a delegated agent reviewer (Claude, or any trusted
//     provider with the `tier-c-delegated` capability), not the owner
//     personally (delegated by Mark 2026-08-03).
//   - SENSITIVE — secrets, API keys, and billing/pricing/payments. These stay
//     the owner's (Mark's) standing hard-block; no provider capability
//     authorizes them. The captain's own control plane (below) is sensitive
//     too: a change there can weaken every later gate.
//
// A path that matches both groups is sensitive: the stronger gate wins.
const TIER_C_DELEGATED_PATTERNS = [
  /(^|\/)(middleware|proxy)\.[cm]?[jt]sx?$/i,
  /(^|\/)(mcp-auth|mcp-acl|mcp-server|authz)\.[cm]?[jt]sx?$/i,
  /(^|\/)[^/]*(auth|consent|security)[^/]*\.[cm]?[jt]sx?$/i,
  /(^|\/)(auth|consent|security)(\/|$)/i,
  /\/esp(\/|$)/i,
  /(^|\/)security-gate\.ya?ml$/i,
];

const TIER_C_SENSITIVE_PATTERNS = [
  /(^|\/)[^/]*(secret|stripe)[^/]*\.[cm]?[jt]sx?$/i,
  /(^|\/)[^/]*api[-_]?key[^/]*\.[cm]?[jt]sx?$/i,
  /(^|\/)(checkout|billing|payments?)(\/|$)/i,
  /\/webhooks\/stripe(\/|$)/i,
];

function normalizeFiles(files) {
  if (!Array.isArray(files)) {
    throw new TypeError("files must be an array");
  }
  return files.map((file) => {
    if (typeof file !== "string" || file.length === 0) {
      throw new TypeError("every changed file must be a non-empty string");
    }
    return file.replaceAll("\\", "/").replace(/^\.?\//, "");
  });
}

function normalizeLabels(labels) {
  if (!Array.isArray(labels)) {
    throw new TypeError("labels must be an array");
  }
  return labels.map((label) => {
    const name = typeof label === "string" ? label : label?.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new TypeError("every label must have a non-empty name");
    }
    return name.trim().toLowerCase();
  });
}

export function classifyPullRequestRisk(files, metadata = {}) {
  const normalized = normalizeFiles(files);
  const prLabels = normalizeLabels(metadata.prLabels ?? []);
  const linkedIssueLabels = normalizeLabels(metadata.linkedIssueLabels ?? []);
  const gateLabels = [...new Set([...prLabels, ...linkedIssueLabels])];
  const schemaFiles = normalized.filter(
    (file) =>
      file === "prisma/schema.prisma" || file.startsWith("prisma/migrations/")
  );
  const controlFiles = normalized.filter(
    (file) =>
      TIER_C_CONTROL_FILES.has(file) ||
      AGENT_RULE_FILE_NAMES.has(file.split("/").pop().toLowerCase()) ||
      AGENT_RULE_ROOTS.some((root) => file.toLowerCase().startsWith(root))
  );
  const tierCSensitiveFiles = normalized.filter(
    (file) =>
      controlFiles.includes(file) ||
      TIER_C_SENSITIVE_PATTERNS.some((pattern) => pattern.test(file))
  );
  const tierCDelegatedFiles = normalized.filter(
    (file) =>
      !tierCSensitiveFiles.includes(file) &&
      (TIER_C_DELEGATED_CONTROL_FILES.has(file) ||
        WORKFLOW_INVOKED_SCRIPT_FILES.has(file) ||
        WORKFLOW_CONTROL_ROOTS.some((root) => file.startsWith(root)) ||
        TIER_C_DELEGATED_PATTERNS.some((pattern) => pattern.test(file)))
  );
  const ownerMergeFiles = normalized.filter(
    (file) =>
      controlFiles.includes(file) ||
      OWNER_MERGE_FILES.has(file) ||
      WORKFLOW_CONTROL_ROOTS.some((root) => file.startsWith(root))
  );
  const tierCFiles = normalized.filter(
    (file) =>
      tierCSensitiveFiles.includes(file) || tierCDelegatedFiles.includes(file)
  );
  const schemaByMetadata = gateLabels.includes(SCHEMA_GATE_LABEL);
  const tierCByMetadata = gateLabels.includes(TIER_C_GATE_LABEL);
  const ownerRequiredByMetadata = gateLabels.includes(OWNER_REQUIRED_GATE_LABEL);
  const tierC =
    tierCFiles.length > 0 || tierCByMetadata || ownerRequiredByMetadata;
  // The label-only owner-gate-tierc case is delegated Tier-C (2026-10-05); only
  // carve-out files or the explicit owner-gate-sensitive label are sensitive.
  const tierCSensitive =
    tierCSensitiveFiles.length > 0 || ownerRequiredByMetadata;
  const tierCReason = tierC
    ? tierCSensitive
      ? "sensitive"
      : "delegated"
    : null;
  const majorBump = gateLabels.includes(MAJOR_BUMP_GATE_LABEL);
  const schema = schemaFiles.length > 0 || schemaByMetadata;
  const ownerGated = schema || tierC || majorBump;
  // Owner required only for the carve-outs: control files and secrets/billing
  // (tierCSensitive) and schema/migrations. Major bumps are delegated.
  const ownerRequired = tierCSensitive || schema;
  const delegated = ownerGated && !ownerRequired;

  return {
    risk: schema
      ? "schema"
      : tierC
        ? "tier-c"
        : majorBump
          ? "major-bump"
          : "routine",
    schema,
    tierC,
    majorBump,
    ownerGated,
    tierCReason,
    tierCSensitive,
    ownerRequired,
    delegated,
    schemaFiles,
    tierCFiles,
    tierCSensitiveFiles,
    tierCDelegatedFiles,
    ownerMergeFiles,
    gateLabels: gateLabels.filter(
      (label) =>
        label === SCHEMA_GATE_LABEL ||
        label === TIER_C_GATE_LABEL ||
        label === OWNER_REQUIRED_GATE_LABEL ||
        label === MAJOR_BUMP_GATE_LABEL
    ),
  };
}

// Mutable pagination alone cannot prove which revision supplied the paths.
// Compare both sides of renames against the immutable PR merge-base diff.
export function verifyRiskPaths(before, after, rows, snapshot, expectedHead) {
  if (
    !FULL_SHA_PATTERN.test(before?.head ?? "") ||
    !FULL_SHA_PATTERN.test(before?.base ?? "") ||
    (expectedHead !== undefined && before.head !== expectedHead) ||
    before.head !== after?.head || before.base !== after?.base ||
    !Number.isSafeInteger(before.count) || before.count !== after?.count ||
    before.count !== rows.length
  ) throw new Error("PR revision or changed-file count is inconsistent");

  const paths = new Set();
  const destinations = new Set();
  for (const { filename, previous_filename: old, status } of rows) {
    if (!filename || typeof filename !== "string" || destinations.has(filename)) {
      throw new Error("Invalid or duplicate PR filename");
    }
    destinations.add(filename);
    paths.add(filename);
    if (status === "renamed") {
      if (!old || typeof old !== "string") throw new Error("Missing rename source");
      paths.add(old);
    }
  }
  if (!snapshot || snapshot.size !== paths.size || [...paths].some(path => !snapshot.has(path))) {
    throw new Error("PR paths differ from the immutable comparison");
  }
  return [...paths];
}

async function revisionPaths(repo, base, head) {
  const comparison = await ghJson([
    "api", `repos/${repo}/compare/${base}...${head}`,
    "--jq", "{ancestor: .merge_base_commit.sha, rows: [.files[] | {filename, previous_filename, status}]}",
  ]);
  if (!FULL_SHA_PATTERN.test(comparison?.ancestor ?? "") || !Array.isArray(comparison.rows)) {
    throw new Error("Missing merge-base comparison");
  }
  // The compare endpoint returns at most 300 file entries, even with pagination.
  if (comparison.rows.length < 300) {
    return new Set(comparison.rows.flatMap(row =>
      row.status === "renamed" ? [row.previous_filename, row.filename] : [row.filename]
    ));
  }
  const [left, right] = await Promise.all([comparison.ancestor, head].map(async sha => {
    const result = await ghJson(["api", `repos/${repo}/git/trees/${sha}?recursive=1`]);
    const index = treeModeIndex(result);
    if (!index || index.size !== result.tree.filter(row => row.type !== "tree").length) {
      throw new Error("Incomplete revision tree");
    }
    return index;
  }));
  return new Set([...left.keys(), ...right.keys()].filter(path => left.get(path) !== right.get(path)));
}

export async function fetchPullRequestFiles(repo, pullNumber, expectedHead) {
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error("repo must be an owner/name identifier");
  }
  if (!/^\d+$/.test(String(pullNumber))) {
    throw new Error("pull number must be a positive integer");
  }

  const metadata = () => ghJson([
    "api", `repos/${repo}/pulls/${pullNumber}`, "--jq",
    "{head: .head.sha, base: .base.sha, count: .changed_files}",
  ]);
  const before = await metadata();
  if (!FULL_SHA_PATTERN.test(before?.base ?? "") || !FULL_SHA_PATTERN.test(before?.head ?? "")) {
    throw new Error("Invalid PR revision");
  }
  const { stdout } = await execFileAsync(
    "gh",
    [
      "api",
      "--paginate",
      // Emit only path metadata. The files endpoint includes each file's patch,
      // and a large sync PR (2,655 files, about 17 MB of JSON) overflowed the
      // execFile maxBuffer below when the full payload was returned.
      "--jq",
      ".[] | {filename, previous_filename, status} | tojson",
      `repos/${repo}/pulls/${pullNumber}/files?per_page=100`,
    ],
    {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      env: process.env,
    }
  );
  // tojson keeps one filename per line even when the name contains a newline.
  const rows = stdout
    .split(String.fromCharCode(10))
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  const snapshot = await revisionPaths(repo, before.base, before.head);
  return verifyRiskPaths(before, await metadata(), rows, snapshot, expectedHead);
}

async function ghJson(args) {
  const { stdout } = await execFileAsync("gh", args, {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    env: process.env,
  });
  return JSON.parse(stdout);
}

async function fetchIssueLabels(repo, issueNumber) {
  const issue = await ghJson([
    "api",
    `repos/${repo}/issues/${issueNumber}`,
  ]);
  return issue.labels ?? [];
}

export async function fetchPullRequestRiskContext(repo, pullNumber, expectedHead) {
  const [files, pullRequest, closingIssues] = await Promise.all([
    fetchPullRequestFiles(repo, pullNumber, expectedHead),
    ghJson(["api", `repos/${repo}/issues/${pullNumber}`]),
    ghJson([
      "pr",
      "view",
      String(pullNumber),
      "--repo",
      repo,
      "--json",
      "closingIssuesReferences",
    ]),
  ]);
  const linkedIssueLabelGroups = await Promise.all(
    (closingIssues.closingIssuesReferences ?? []).map((issue) => {
      const owner = issue?.repository?.owner?.login;
      const name = issue?.repository?.name;
      const issueRepo = owner && name ? `${owner}/${name}` : repo;
      return fetchIssueLabels(issueRepo, issue.number);
    })
  );

  return {
    files,
    prLabels: pullRequest.labels ?? [],
    linkedIssueLabels: linkedIssueLabelGroups.flat(),
  };
}

function outputLines(classification) {
  return [
    `risk=${classification.risk}`,
    `schema=${classification.schema}`,
    `tierc=${classification.tierC}`,
    `major_bump=${classification.majorBump}`,
    `owner_gated=${classification.ownerGated}`,
    `owner_required=${classification.ownerRequired}`,
    `delegated=${classification.delegated}`,
    `tier_c_reason=${classification.tierCReason}`,
  ];
}

async function readStandardInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv) {
  const args = { repo: null, pullNumber: null, filesPath: null, githubOutput: null };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--repo") {
      args.repo = argv[++index];
    } else if (value === "--pr") {
      args.pullNumber = argv[++index];
    } else if (value === "--files") {
      args.filesPath = argv[++index];
    } else if (value === "--github-output") {
      args.githubOutput = argv[++index];
    } else {
      throw new Error(`unknown argument: ${value}`);
    }
  }

  const input =
    args.repo && args.pullNumber
      ? await fetchPullRequestRiskContext(args.repo, args.pullNumber)
      : args.filesPath
        ? JSON.parse(await readFile(args.filesPath, "utf8"))
        : JSON.parse(await readStandardInput());
  const context = Array.isArray(input) ? { files: input } : input;
  const classification = classifyPullRequestRisk(context.files, context);

  if (args.githubOutput) {
    await appendFile(args.githubOutput, `${outputLines(classification).join("\n")}\n`);
  }
  process.stdout.write(`${JSON.stringify(classification)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`PR risk classification failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

export { FULL_SHA_PATTERN };
