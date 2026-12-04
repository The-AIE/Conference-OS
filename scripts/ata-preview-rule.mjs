#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Consistency guard for the conference-os-ata / conference-os-demo Ignored
 * Build Step (#1477).
 *
 * The rehearsal path (`previewBranchName()`) depends on a live Vercel
 * project setting (`commandForIgnoringBuildStep`). The three in-repo
 * sources must state the same rule, and that rule is judged STRUCTURALLY:
 * the parsed condition's term SET must equal the canonical set exactly —
 * `{env == production, ref == ata/*}` for ata, `{env == production}` for
 * demo — with matched => BUILD (exit 1) and unmatched => SKIP (exit 0).
 * Exact-set equality is an exclusivity PROOF: it rejects any smuggled term
 * the canonical rule does not contain (e.g. an undeclared `|| ref ==
 * hotfix/*`), which a fixed probe matrix could not catch because no probe
 * ref happened to hit the new prefix (#1497). An unsupported command form
 * fails closed ("cannot evaluate" is never a pass). The optional `--live`
 * path uses the same oracle.
 *
 * Kept deliberately while the ATA install is in the map: the Vercel setting it
 * checks is live. It is removed together with the ATA install (#2412 PR 4).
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
import { isMainModule } from "./lib/is-main.mjs";

import { previewBranchName } from "./rehearse-install-upgrade.mjs";
import { loadInstallMap } from "./resolve-deployment-database-url.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEPLOYMENT_DOC = "docs/DEPLOYMENT.md";
export const RUNBOOK_DOC = "docs/runbooks/ata-upgrade.md";
export const REHEARSAL_SCRIPT = "scripts/rehearse-install-upgrade.mjs";
export const INSTALL_MAP = "config/install-database-map.json";

export const ATA_PROJECT = "conference-os-ata";
export const DEMO_PROJECT = "conference-os-demo";

// The live check resolves its team from the operator environment.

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
 * @typedef {{ type: "env", value: string } | { type: "ref", glob: string }} CanonicalTerm
 */

/**
 * The EXACT term set each project's ignore command must contain — no more,
 * no less. This is the exclusivity proof #1497 asks for: earlier revisions
 * probed a fixed list of refs, so a command that OR'd in an undeclared
 * eighth prefix (`|| [[ "$VERCEL_GIT_COMMIT_REF" == hotfix/* ]]`) passed
 * clean because no probe ref happened to hit it. Adding more probe rows
 * cannot close that — the next undeclared prefix slips through the same way.
 * Asserting the parsed term SET equals this set exactly rejects any smuggled
 * term structurally, whatever prefix it names, while matched => BUILD /
 * unmatched => SKIP fixes the polarity.
 *
 * conference-os-ata: build production AND `ata/*` previews; skip all else.
 * conference-os-demo: build production only; skip every preview.
 *
 * @type {{ ata: CanonicalTerm[], demo: CanonicalTerm[] }}
 */
export const CANONICAL_TERMS = {
  ata: [
    { type: "env", value: "production" },
    { type: "ref", glob: "ata/*" },
  ],
  demo: [
    { type: "env", value: "production" },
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
  const original = String(command ?? "");
  // Bash word-splits on ASCII IFS whitespace only (space, tab, newline; CR
  // tolerated in a doc's CRLF). JS `\s` ALSO matches U+00A0, U+2028, U+FEFF,
  // form feed, etc. Collapsing those to an ASCII space would model a command
  // bash cannot even tokenize (`if [ ... ]` is a syntax error, not the
  // canonical exit 0/1) as canonical — a fail-OPEN false green in the live
  // path (#1497 review). Reject any non-shell whitespace before normalizing.
  if (/[^\S \t\r\n]/.test(original)) {
    return {
      ok: false,
      unsupported: true,
      reason: "ignore command contains non-shell (non-ASCII) whitespace",
    };
  }
  const src = original.replace(/[ \t\r\n]+/g, " ").trim();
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
 * @returns {CanonicalTerm[] | null}
 */
export function canonicalTermsForProject(project) {
  if (project === ATA_PROJECT) return CANONICAL_TERMS.ata;
  if (project === DEMO_PROJECT) return CANONICAL_TERMS.demo;
  return null;
}

/**
 * @param {CanonicalTerm | { type: "env", value: string } | { type: "ref", glob: string }} term
 * @returns {string}
 */
export function termKey(term) {
  return term.type === "env"
    ? `env == ${term.value}`
    : `ref == ${term.glob}`;
}

/**
 * Structural exclusivity proof (#1497). Parse the ignore command and assert:
 *   - it is a supported `if COND; then exit 1; else exit 0; fi` shape;
 *   - matched => BUILD (thenExit 1) and unmatched => SKIP (elseExit 0);
 *   - the parsed term SET equals the project's canonical set EXACTLY — every
 *     canonical term present, no extra term, no repeated term.
 *
 * Exact-set equality is what a fixed BUILD/SKIP probe matrix could not give:
 * a matrix answers "does each probed ref get the right outcome", so a command
 * that builds an eighth, undeclared prefix passes it clean. This answers "is
 * the rule EXACTLY the canonical rule", so a smuggled term is rejected on its
 * structure regardless of which prefix it names. "Cannot evaluate" is always
 * a failure, never a pass.
 *
 * @param {string | null | undefined} command
 * @param {string} project
 * @param {string} [label]
 * @returns {{
 *   ok: boolean,
 *   unsupported: boolean,
 *   errors: string[],
 *   terms: Array<{ type: "env", value: string } | { type: "ref", glob: string }>,
 * }}
 */
export function assertCanonicalCommand(command, project, label = project) {
  const canonical = canonicalTermsForProject(project);
  if (!canonical) {
    return {
      ok: false,
      unsupported: false,
      errors: [`${label}: no canonical term set defined`],
      terms: [],
    };
  }
  const parsed = parseIgnoreCommand(command);
  if (!parsed.ok) {
    return {
      ok: false,
      unsupported: true,
      errors: [`${label}: cannot evaluate ignore command: ${parsed.reason}`],
      terms: [],
    };
  }

  const errors = [];
  if (parsed.thenExit !== 1 || parsed.elseExit !== 0) {
    errors.push(
      `${label}: ignore command has non-canonical exit codes (then exit ${parsed.thenExit}; else exit ${parsed.elseExit}); expected matched -> ${BUILD} (exit 1), unmatched -> ${SKIP} (exit 0)`,
    );
  }

  const wantKeys = canonical.map(termKey);
  const wantList = `{${wantKeys.join(", ")}}`;
  const wantSet = new Set(wantKeys);

  const gotKeys = parsed.terms.map(termKey);
  const seen = new Set();
  const dupes = [];
  for (const key of gotKeys) {
    if (seen.has(key)) dupes.push(key);
    else seen.add(key);
  }
  if (dupes.length > 0) {
    errors.push(
      `${label}: ignore command repeats term(s) ${JSON.stringify(dupes.join(", "))}; canonical rule is exactly ${wantList}`,
    );
  }
  for (const key of seen) {
    if (!wantSet.has(key)) {
      errors.push(
        `${label}: ignore command contains a non-canonical term (${key}); canonical rule is exactly ${wantList}`,
      );
    }
  }
  for (const key of wantSet) {
    if (!seen.has(key)) {
      errors.push(
        `${label}: ignore command is missing the canonical term (${key}); canonical rule is exactly ${wantList}`,
      );
    }
  }

  return { ok: errors.length === 0, unsupported: false, errors, terms: parsed.terms };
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
    ? assertCanonicalCommand(deploymentAta, ATA_PROJECT, `${DEPLOYMENT_DOC} ${ATA_PROJECT}`)
    : { ok: false, unsupported: false, errors: [], terms: [] };
  const demoEval = deploymentDemo
    ? assertCanonicalCommand(deploymentDemo, DEMO_PROJECT, `${DEPLOYMENT_DOC} ${DEMO_PROJECT}`)
    : { ok: false, unsupported: false, errors: [], terms: [] };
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
    terms: { ata: ataEval.terms, demo: demoEval.terms },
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
  const teamId = process.env.VERCEL_TEAM_ID?.trim();
  if (!teamId || !/^team_[A-Za-z0-9]+$/.test(teamId)) {
    throw new Error("VERCEL_TEAM_ID is required for --live; refusing an unscoped hosting request");
  }
  const url =
    `https://api.vercel.com/v9/projects/${encodeURIComponent(project)}` +
    `?teamId=${encodeURIComponent(teamId)}`;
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
  const terms = { ata: [], demo: [] };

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
    const evaled = assertCanonicalCommand(live, project, `${project} live`);
    if (project === ATA_PROJECT) terms.ata = evaled.terms;
    else terms.demo = evaled.terms;
    errors.push(...evaled.errors);
    if (body?.autoExposeSystemEnvs !== true) {
      errors.push(
        `${project} autoExposeSystemEnvs is ${JSON.stringify(body?.autoExposeSystemEnvs)}; documented as true (#1477)`,
      );
    }
  }

  return { ok: errors.length === 0, errors, terms };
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

const invokedDirectly = isMainModule(import.meta.url);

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
