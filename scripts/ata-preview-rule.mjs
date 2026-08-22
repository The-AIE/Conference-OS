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
 * sources must state the same rule, and that rule is judged by evaluating
 * its semantics against a required BUILD/SKIP matrix — not by substring
 * checks. An unsupported command form fails closed ("cannot evaluate" is
 * never a pass). The optional `--live` path uses the same oracle.
 *
 * Default (no flags): read the repo files. No network.
 * `--live`: also GET /v9/projects/{id} and evaluate with the same
 *           semantic oracle. Needs VERCEL_TOKEN. Never call this from a
 *           unit test.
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
  const src = String(command ?? "");
  // Inside [[ ]], a quoted RHS is a literal string comparison, not a glob.
  // Fail closed: matching the quoted form would model "ata/*" as a glob.
  if (/\$VERCEL_GIT_COMMIT_REF"\s*==\s*["']/.test(src)) {
    return null;
  }
  const match = src.match(
    /\$VERCEL_GIT_COMMIT_REF"\s*==\s*([A-Za-z0-9._-]+\/\*)/,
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

/** Vercel Ignored Build Step: exit 1 proceeds with the build; exit 0 skips. */
export const BUILD = "BUILD";
export const SKIP = "SKIP";

/**
 * Required outcomes for each project. Production is `VERCEL_ENV=production`.
 * Preview rows use `VERCEL_ENV=preview` plus the named git ref.
 *
 * conference-os-ata: production BUILD; `ata/*` preview BUILD; ordinary SKIP.
 * conference-os-demo: production BUILD; any preview SKIP.
 *
 * @typedef {{ env: string, ref: string, expect: typeof BUILD | typeof SKIP }} MatrixCase
 * @type {{ ata: MatrixCase[], demo: MatrixCase[] }}
 */
export const SEMANTIC_MATRIX = {
  ata: [
    { env: "production", ref: "main", expect: BUILD },
    { env: "production", ref: "ata/probe", expect: BUILD },
    { env: "preview", ref: "ata/anything", expect: BUILD },
    { env: "preview", ref: "ata/probe", expect: BUILD },
    { env: "preview", ref: "main", expect: SKIP },
    { env: "preview", ref: "feat/x", expect: SKIP },
    { env: "preview", ref: "release", expect: SKIP },
    { env: "preview", ref: "atatest/x", expect: SKIP },
    { env: "preview", ref: "feature/ata/x", expect: SKIP },
    { env: "preview", ref: "ATA/x", expect: SKIP },
    { env: "preview", ref: "ata", expect: SKIP },
  ],
  demo: [
    { env: "production", ref: "main", expect: BUILD },
    { env: "production", ref: "ata/probe", expect: BUILD },
    { env: "preview", ref: "ata/anything", expect: SKIP },
    { env: "preview", ref: "ata/probe", expect: SKIP },
    { env: "preview", ref: "main", expect: SKIP },
    { env: "preview", ref: "feat/x", expect: SKIP },
    { env: "preview", ref: "atatest/x", expect: SKIP },
  ],
};

/**
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
  let re = "^";
  for (const ch of glob) {
    re += ch === "*" ? ".*" : escapeRe(ch);
  }
  re += "$";
  return new RegExp(re);
}

/**
 * Parse the exact ignore-command shapes this repo uses. Anything else is
 * unsupported — the caller must fail closed, not treat it as correct.
 *
 * @param {string | null | undefined} command
 * @returns {{
 *   ok: true,
 *   thenExit: 0 | 1,
 *   elseExit: 0 | 1,
 *   terms: Array<{ type: "env", value: string } | { type: "ref", glob: string }>,
 * } | { ok: false, unsupported: true, reason: string }}
 */
export function parseIgnoreCommand(command) {
  const src = String(command ?? "").trim().replace(/\s+/g, " ");
  if (!src) {
    return { ok: false, unsupported: true, reason: "empty ignore command" };
  }
  const match = src.match(/^if (.+?); then exit (0|1); else exit (0|1); fi$/);
  if (!match) {
    return {
      ok: false,
      unsupported: true,
      reason:
        'unsupported ignore-command form (expected `if COND; then exit N; else exit M; fi` with N,M in {0,1})',
    };
  }
  const condition = match[1].trim();
  if (/\s&&\s|&&/.test(condition)) {
    return {
      ok: false,
      unsupported: true,
      reason: "&& is not a supported ignore-command form",
    };
  }
  if (/`|\$\(|\$\{/.test(condition)) {
    return {
      ok: false,
      unsupported: true,
      reason: "command substitution is not a supported ignore-command form",
    };
  }

  const terms = [];
  const parts = condition.split(/\s*\|\|\s*/);
  for (const part of parts) {
    const term = parseConditionTerm(part.trim());
    if (!term.ok) return term;
    terms.push(term.term);
  }
  if (terms.length === 0) {
    return { ok: false, unsupported: true, reason: "empty condition" };
  }

  return {
    ok: true,
    thenExit: /** @type {0 | 1} */ (Number(match[2])),
    elseExit: /** @type {0 | 1} */ (Number(match[3])),
    terms,
  };
}

/**
 * @param {string} raw
 * @returns {{
 *   ok: true,
 *   term: { type: "env", value: string } | { type: "ref", glob: string },
 * } | { ok: false, unsupported: true, reason: string }}
 */
function parseConditionTerm(raw) {
  const env = raw.match(/^\[\s*"\$VERCEL_ENV"\s*(?:==|=)\s*"([^"]*)"\s*\]$/)
    || raw.match(/^\[\[\s*"\$VERCEL_ENV"\s*(?:==|=)\s*"([^"]*)"\s*\]\]$/);
  if (env) {
    return { ok: true, term: { type: "env", value: env[1] } };
  }
  // Inside [[ ]], a quoted RHS is a literal string comparison, not a glob.
  // Fail closed: glob-matching the quoted form would report BUILD for ata/*
  // previews that bash would actually SKIP.
  const quotedRef = raw.match(
    /^\[\[\s*"\$VERCEL_GIT_COMMIT_REF"\s*(?:==|=)\s*"([^"]+)"\s*\]\]$/,
  );
  if (quotedRef) {
    return {
      ok: false,
      unsupported: true,
      reason:
        "quoted commit-ref RHS is a bash literal comparison, not a glob",
    };
  }
  const ref = raw.match(
    /^\[\[\s*"\$VERCEL_GIT_COMMIT_REF"\s*(?:==|=)\s*([A-Za-z0-9._*/-]+)\s*\]\]$/,
  );
  if (ref) {
    const glob = ref[1];
    if (!glob || /[^A-Za-z0-9._*/-]/.test(glob)) {
      return {
        ok: false,
        unsupported: true,
        reason: `unsupported commit-ref glob ${JSON.stringify(glob)}`,
      };
    }
    return { ok: true, term: { type: "ref", glob } };
  }
  return {
    ok: false,
    unsupported: true,
    reason: `unsupported condition term: ${raw || "(empty)"}`,
  };
}

/**
 * Evaluate one ignore command against one Vercel env/ref pair.
 * Unsupported forms return `{ ok: false, unsupported: true }` — never BUILD/SKIP.
 *
 * @param {string | null | undefined} command
 * @param {{ env: string, ref: string }} input
 * @returns {{
 *   ok: true,
 *   outcome: typeof BUILD | typeof SKIP,
 *   exitCode: 0 | 1,
 * } | { ok: false, unsupported: true, reason: string }}
 */
export function evaluateIgnoreCommand(command, input) {
  const parsed = parseIgnoreCommand(command);
  if (!parsed.ok) return parsed;
  const env = String(input?.env ?? "");
  const ref = String(input?.ref ?? "");
  let hit = false;
  for (const term of parsed.terms) {
    if (term.type === "env" && env === term.value) {
      hit = true;
      break;
    }
    if (term.type === "ref" && globToRegExp(term.glob).test(ref)) {
      hit = true;
      break;
    }
  }
  const exitCode = hit ? parsed.thenExit : parsed.elseExit;
  return {
    ok: true,
    outcome: exitCode === 1 ? BUILD : SKIP,
    exitCode,
  };
}

/**
 * @param {string} project
 * @returns {MatrixCase[]}
 */
export function matrixForProject(project) {
  if (project === ATA_PROJECT) return SEMANTIC_MATRIX.ata;
  if (project === DEMO_PROJECT) return SEMANTIC_MATRIX.demo;
  return [];
}

/**
 * Compare a command's evaluated outcomes to the canonical matrix.
 * "Cannot evaluate" is always a failure, never a pass.
 *
 * @param {string | null | undefined} command
 * @param {string} project
 * @param {string} [label]
 */
export function evaluateCommandMatrix(command, project, label = project) {
  const matrix = matrixForProject(project);
  if (matrix.length === 0) {
    return {
      ok: false,
      unsupported: false,
      errors: [`${label}: no semantic matrix defined`],
      rows: [],
    };
  }
  const parsed = parseIgnoreCommand(command);
  if (!parsed.ok) {
    return {
      ok: false,
      unsupported: true,
      errors: [`${label}: cannot evaluate ignore command: ${parsed.reason}`],
      rows: [],
    };
  }
  /** @type {Array<MatrixCase & { actual: typeof BUILD | typeof SKIP }>} */
  const rows = [];
  const errors = [];
  for (const row of matrix) {
    const result = evaluateIgnoreCommand(command, row);
    if (!result.ok) {
      return {
        ok: false,
        unsupported: true,
        errors: [`${label}: cannot evaluate ignore command: ${result.reason}`],
        rows,
      };
    }
    rows.push({ ...row, actual: result.outcome });
    if (result.outcome !== row.expect) {
      errors.push(
        `${label}: VERCEL_ENV=${row.env} VERCEL_GIT_COMMIT_REF=${row.ref} -> ${result.outcome}; expected ${row.expect}`,
      );
    }
  }
  return { ok: errors.length === 0, unsupported: false, errors, rows };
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

  const ataPrefix = input.ataPrefix ?? "";
  if (ataPrefix !== "ata/") {
    errors.push(`install map branchPrefix for ATA is ${JSON.stringify(ataPrefix)}; expected "ata/"`);
  }
  if (!String(input.previewBranch ?? "").startsWith("ata/")) {
    errors.push(
      `previewBranchName() produced ${JSON.stringify(input.previewBranch)}; expected an ata/ prefix so the live ignore command builds the rehearsal`,
    );
  }

  const ataEval = deploymentAta
    ? evaluateCommandMatrix(deploymentAta, ATA_PROJECT, `${DEPLOYMENT_DOC} ${ATA_PROJECT}`)
    : { ok: false, unsupported: false, errors: [], rows: [] };
  const demoEval = deploymentDemo
    ? evaluateCommandMatrix(deploymentDemo, DEMO_PROJECT, `${DEPLOYMENT_DOC} ${DEMO_PROJECT}`)
    : { ok: false, unsupported: false, errors: [], rows: [] };
  errors.push(...ataEval.errors, ...demoEval.errors);

  if (deploymentAta && String(input.previewBranch ?? "").startsWith("ata/")) {
    const rehearsal = evaluateIgnoreCommand(deploymentAta, {
      env: "preview",
      ref: String(input.previewBranch),
    });
    if (!rehearsal.ok) {
      errors.push(
        `${DEPLOYMENT_DOC} ${ATA_PROJECT}: cannot evaluate previewBranchName() ${JSON.stringify(input.previewBranch)}: ${rehearsal.reason}`,
      );
    } else if (rehearsal.outcome !== BUILD) {
      errors.push(
        `${DEPLOYMENT_DOC} ${ATA_PROJECT}: previewBranchName() ${JSON.stringify(input.previewBranch)} -> ${rehearsal.outcome}; expected ${BUILD} so the live ignore command builds the rehearsal`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    commands: { ata: deploymentAta, demo: deploymentDemo },
    matrix: { ata: ataEval.rows, demo: demoEval.rows },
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
 *   fetchProject?: typeof fetchVercelProject,
 * }} opts
 */
export async function checkLiveProjects(opts) {
  const token = opts.token ?? "";
  const errors = [];
  const fetchProject = opts.fetchProject ?? fetchVercelProject;
  const matrix = { ata: [], demo: [] };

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
    if (!live) {
      errors.push(
        `${project}: live commandForIgnoringBuildStep is missing; cannot evaluate`,
      );
      continue;
    }
    const evaled = evaluateCommandMatrix(live, project, `${project} live`);
    if (project === ATA_PROJECT) matrix.ata = evaled.rows;
    else matrix.demo = evaled.rows;
    errors.push(...evaled.errors);
    if (body?.autoExposeSystemEnvs !== true) {
      errors.push(
        `${project} autoExposeSystemEnvs is ${JSON.stringify(body?.autoExposeSystemEnvs)}; documented as true (#1477)`,
      );
    }
  }

  return { ok: errors.length === 0, errors, matrix };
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
  const live = await checkLiveProjects({ token });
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
