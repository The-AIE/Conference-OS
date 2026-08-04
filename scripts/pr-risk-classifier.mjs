/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFile } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;

// The control plane that decides what may merge and on whose evidence. A change
// here can weaken every later gate, including the unattended merge authority
// itself, so it never travels the routine lane.
const TIER_C_CONTROL_FILES = new Set([
  ".github/review-evidence-trust.json",
  ".github/workflows/dependabot-risk-triage.yml",
  ".github/workflows/merge-on-green.yml",
  ".github/workflows/pr-risk-triage.yml",
  ".github/workflows/pr-review-evidence.yml",
  "scripts/merge-on-green.mjs",
  "scripts/pr-review-carryover.mjs",
  "scripts/pr-review-evidence.mjs",
  "scripts/pr-risk-classifier.mjs",
]);
const SCHEMA_GATE_LABEL = "owner-gate-schema";
const TIER_C_GATE_LABEL = "owner-gate-tierc";
const MAJOR_BUMP_GATE_LABEL = "owner-gate-major-bump";

const TIER_C_PATTERNS = [
  /(^|\/)(middleware|proxy)\.[cm]?[jt]sx?$/i,
  /(^|\/)(mcp-auth|mcp-acl|mcp-server|authz)\.[cm]?[jt]sx?$/i,
  /(^|\/)[^/]*(auth|consent|security|secret|stripe)[^/]*\.[cm]?[jt]sx?$/i,
  /(^|\/)[^/]*api[-_]?key[^/]*\.[cm]?[jt]sx?$/i,
  /(^|\/)(auth|checkout|consent|billing|payments?|security)(\/|$)/i,
  /\/webhooks\/stripe(\/|$)/i,
  /\/esp(\/|$)/i,
  /(^|\/)security-gate\.ya?ml$/i,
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
  const tierCFiles = normalized.filter(
    (file) =>
      TIER_C_CONTROL_FILES.has(file) ||
      TIER_C_PATTERNS.some((pattern) => pattern.test(file))
  );
  const schemaByMetadata = gateLabels.includes(SCHEMA_GATE_LABEL);
  const tierCByMetadata = gateLabels.includes(TIER_C_GATE_LABEL);
  const majorBump = gateLabels.includes(MAJOR_BUMP_GATE_LABEL);
  const schema = schemaFiles.length > 0 || schemaByMetadata;
  const tierC = tierCFiles.length > 0 || tierCByMetadata;
  const ownerGated = schema || tierC || majorBump;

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
    schemaFiles,
    tierCFiles,
    gateLabels: gateLabels.filter(
      (label) =>
        label === SCHEMA_GATE_LABEL ||
        label === TIER_C_GATE_LABEL ||
        label === MAJOR_BUMP_GATE_LABEL
    ),
  };
}

export async function fetchPullRequestFiles(repo, pullNumber) {
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error("repo must be an owner/name identifier");
  }
  if (!/^\d+$/.test(String(pullNumber))) {
    throw new Error("pull number must be a positive integer");
  }

  const { stdout } = await execFileAsync(
    "gh",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls/${pullNumber}/files?per_page=100`,
    ],
    {
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
      env: process.env,
    }
  );
  const pages = JSON.parse(stdout);
  return pages.flat().map(({ filename }) => filename);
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

export async function fetchPullRequestRiskContext(repo, pullNumber) {
  const [files, pullRequest, closingIssues] = await Promise.all([
    fetchPullRequestFiles(repo, pullNumber),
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
