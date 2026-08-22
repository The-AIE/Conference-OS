#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Consistency guard for the conference-os-ata / conference-os-demo Ignored
 * Build Step (#1477).
 *
 * The rehearsal path (`previewBranchName()`) depends on a live Vercel
 * project setting (`commandForIgnoringBuildStep`). The three in-repo
 * sources must state the same rule, and the prefix `previewBranchName()`
 * produces must match the `ata/*` glob in that rule.
 *
 * Default (no flags): read the repo files. No network.
 * `--live`: also GET /v9/projects/{id} and compare. Needs VERCEL_TOKEN.
 *           Never call this from a unit test.
 *
 * Usage:
 *   node scripts/ata-preview-rule.mjs
 *   node scripts/ata-preview-rule.mjs --live
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { previewBranchName } from "./rehearse-install-upgrade.mjs";
import { loadInstallMap } from "./resolve-deployment-database-url.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEPLOYMENT_DOC = "docs/DEPLOYMENT.md";
export const RUNBOOK_DOC = "docs/runbooks/ata-upgrade.md";
export const REHEARSAL_SCRIPT = "scripts/rehearse-install-upgrade.mjs";
export const INSTALL_MAP = "config/install-database-map.json";

export const ATA_PROJECT = "conference-os-ata";
export const DEMO_PROJECT = "conference-os-demo";

/** Team id recorded in docs/DEPLOYMENT.md (the-aie). Not a secret. */
export const VERCEL_TEAM_ID = "team_uY30O2yqZCvo3E2BptyJQmXi";

const MARKER = "ata-preview-rule";

/**
 * @param {string} value
 */
function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Pull the ignore-command string labeled for a Vercel project.
 * Accepts an HTML comment + fenced block (docs) or a `// marker` plus
 * `// command` pair (scripts).
 *
 * @param {string} text
 * @param {string} project
 * @returns {string | null}
 */
export function extractMarkedCommand(text, project) {
  const source = String(text ?? "");
  const label = escapeRe(project);
  const html = source.match(
    new RegExp(
      `<!--\\s*${MARKER}:${label}\\s*-->\\s*\`\`\`(?:sh|bash)?\\n([\\s\\S]*?)\\n\`\`\``,
    ),
  );
  if (html) return html[1].trim();
  const js = source.match(
    new RegExp(`//\\s*${MARKER}:${label}\\s*\\n\\s*//\\s*(if \\[.*)$`, "m"),
  );
  if (js) return js[1].trim();
  return null;
}

/**
 * @param {string} command
 * @returns {string | null}
 */
export function extractCommitRefGlob(command) {
  const match = String(command ?? "").match(
    /\$VERCEL_GIT_COMMIT_REF"\s*==\s*"?([A-Za-z0-9._-]+\/\*)"?/,
  );
  return match ? match[1] : null;
}

/**
 * @param {string} glob
 * @returns {string | null}
 */
export function prefixFromGlob(glob) {
  if (!glob || !String(glob).endsWith("/*")) return null;
  return String(glob).slice(0, -1);
}

/**
 * @param {{
 *   deploymentText: string,
 *   runbookText: string,
 *   rehearsalText: string,
 *   previewBranch: string,
 *   ataPrefix: string | null | undefined,
 * }} input
 */
export function checkDocumentedSources(input) {
  const errors = [];
  const deploymentAta = extractMarkedCommand(input.deploymentText, ATA_PROJECT);
  const deploymentDemo = extractMarkedCommand(input.deploymentText, DEMO_PROJECT);
  const runbookAta = extractMarkedCommand(input.runbookText, ATA_PROJECT);
  const rehearsalAta = extractMarkedCommand(input.rehearsalText, ATA_PROJECT);

  if (!deploymentAta) {
    errors.push(`${DEPLOYMENT_DOC} is missing the ${ATA_PROJECT} ignore-command marker`);
  }
  if (!deploymentDemo) {
    errors.push(`${DEPLOYMENT_DOC} is missing the ${DEMO_PROJECT} ignore-command marker`);
  }
  if (!runbookAta) {
    errors.push(`${RUNBOOK_DOC} is missing the ${ATA_PROJECT} ignore-command marker`);
  }
  if (!rehearsalAta) {
    errors.push(`${REHEARSAL_SCRIPT} is missing the ${ATA_PROJECT} ignore-command marker`);
  }

  if (deploymentAta && runbookAta && deploymentAta !== runbookAta) {
    errors.push(
      `${DEPLOYMENT_DOC} and ${RUNBOOK_DOC} disagree on the ${ATA_PROJECT} ignore command`,
    );
  }
  if (deploymentAta && rehearsalAta && deploymentAta !== rehearsalAta) {
    errors.push(
      `${DEPLOYMENT_DOC} and ${REHEARSAL_SCRIPT} disagree on the ${ATA_PROJECT} ignore command`,
    );
  }

  if (deploymentDemo && /ata\//.test(deploymentDemo)) {
    errors.push(
      `${DEPLOYMENT_DOC} ${DEMO_PROJECT} command must stay production-only (no ata/* exception)`,
    );
  }
  if (deploymentDemo && !/\$VERCEL_ENV/.test(deploymentDemo)) {
    errors.push(`${DEPLOYMENT_DOC} ${DEMO_PROJECT} command is missing VERCEL_ENV`);
  }

  const glob = deploymentAta ? extractCommitRefGlob(deploymentAta) : null;
  const globPrefix = prefixFromGlob(glob);
  const ataPrefix = input.ataPrefix ?? "";
  if (deploymentAta && glob !== "ata/*") {
    errors.push(
      `${DEPLOYMENT_DOC} ${ATA_PROJECT} command glob is ${glob ?? "(missing)"}; expected ata/*`,
    );
  }
  if (ataPrefix !== "ata/") {
    errors.push(`install map branchPrefix for ATA is ${JSON.stringify(ataPrefix)}; expected "ata/"`);
  }
  if (globPrefix && ataPrefix && globPrefix !== ataPrefix) {
    errors.push(
      `ignore-command glob prefix ${JSON.stringify(globPrefix)} does not match install map branchPrefix ${JSON.stringify(ataPrefix)}`,
    );
  }
  if (!String(input.previewBranch ?? "").startsWith("ata/")) {
    errors.push(
      `previewBranchName() produced ${JSON.stringify(input.previewBranch)}; expected an ata/ prefix so the live ignore command builds the rehearsal`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    commands: { ata: deploymentAta, demo: deploymentDemo },
  };
}

/**
 * @param {string} [root]
 */
export function readRepoSources(root = ROOT) {
  const map = loadInstallMap(path.join(root, INSTALL_MAP));
  const ata = map.installs[ATA_PROJECT];
  return {
    deploymentText: readFileSync(path.join(root, DEPLOYMENT_DOC), "utf8"),
    runbookText: readFileSync(path.join(root, RUNBOOK_DOC), "utf8"),
    rehearsalText: readFileSync(path.join(root, REHEARSAL_SCRIPT), "utf8"),
    previewBranch: previewBranchName(ata, "upgrade-test"),
    ataPrefix: ata?.branchPrefix ?? null,
  };
}

/**
 * @param {string} [root]
 */
export function checkRepo(root = ROOT) {
  return checkDocumentedSources(readRepoSources(root));
}

/**
 * @param {string} project
 * @param {string} token
 * @param {typeof fetch} [fetchImpl]
 */
export async function fetchVercelProject(project, token, fetchImpl = globalThis.fetch) {
  if (!token) {
    throw new Error("VERCEL_TOKEN is required for --live (do not hard-code it)");
  }
  const url =
    `https://api.vercel.com/v9/projects/${encodeURIComponent(project)}` +
    `?teamId=${encodeURIComponent(VERCEL_TEAM_ID)}`;
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`GET /v9/projects/${project} -> ${response.status}`);
  }
  return response.json();
}

/**
 * Opt-in live check. Call only from the CLI `--live` path, never from tests
 * against the real API.
 *
 * @param {{
 *   token?: string,
 *   commands: { ata: string | null, demo: string | null },
 *   fetchProject?: typeof fetchVercelProject,
 * }} opts
 */
export async function checkLiveProjects(opts) {
  const token = opts.token ?? "";
  const errors = [];
  const fetchProject = opts.fetchProject ?? fetchVercelProject;
  const expected = {
    [ATA_PROJECT]: opts.commands.ata,
    [DEMO_PROJECT]: opts.commands.demo,
  };

  for (const project of [ATA_PROJECT, DEMO_PROJECT]) {
    let body;
    try {
      body = await fetchProject(project, token);
    } catch (err) {
      errors.push(`${project}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const live = typeof body?.commandForIgnoringBuildStep === "string"
      ? body.commandForIgnoringBuildStep.trim()
      : null;
    const want = expected[project];
    if (!want) {
      errors.push(`${project}: documented command is missing; cannot compare to live`);
      continue;
    }
    if (live !== want) {
      errors.push(
        `${project} live commandForIgnoringBuildStep does not match ${DEPLOYMENT_DOC}\n` +
          `  live: ${live ?? "(unset)"}\n` +
          `  docs: ${want}`,
      );
    }
    if (body?.autoExposeSystemEnvs !== true) {
      errors.push(
        `${project} autoExposeSystemEnvs is ${JSON.stringify(body?.autoExposeSystemEnvs)}; documented as true (#1477)`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

function parseArgs(argv) {
  const out = { live: false, help: false };
  for (const arg of argv) {
    if (arg === "--live") out.live = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(
      "Usage: node scripts/ata-preview-rule.mjs [--live]\n" +
        "  default  compare in-repo sources (no network)\n" +
        "  --live   also GET /v9/projects/{id} (requires VERCEL_TOKEN)",
    );
    return 0;
  }

  const local = checkRepo();
  if (!local.ok) {
    console.error("ata-preview-rule: in-repo sources disagree:\n");
    for (const error of local.errors) console.error(`  - ${error}`);
    return 1;
  }
  console.log(
    `ata-preview-rule: OK — ${ATA_PROJECT} and ${DEMO_PROJECT} commands agree; previewBranchName() uses ata/`,
  );

  if (!opts.live) return 0;

  const token = process.env.VERCEL_TOKEN ?? "";
  if (!token) {
    console.error("ata-preview-rule --live: set VERCEL_TOKEN (do not hard-code it)");
    return 1;
  }
  const live = await checkLiveProjects({ token, commands: local.commands });
  if (!live.ok) {
    console.error("ata-preview-rule: live Vercel setting does not match docs:\n");
    for (const error of live.errors) console.error(`  - ${error}`);
    return 1;
  }
  console.log(
    `ata-preview-rule: live API matches ${DEPLOYMENT_DOC} for ${ATA_PROJECT} and ${DEMO_PROJECT}`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    },
  );
}
