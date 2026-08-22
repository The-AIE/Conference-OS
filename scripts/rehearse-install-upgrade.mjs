#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Rehearse an install upgrade on a Preview deployment (#1090 / #462).
 *
 * Wraps the manual steps from docs/runbooks/ata-upgrade.md §2:
 *   1. Ensure a Preview branch exists for the install (e.g. ata/<name>)
 *   2. Trigger a Preview deploy on that install's Vercel project
 *   3. Wait for the build and scan logs for the safety signals already defined:
 *        [database-env-isolation] Non-production environments are not targeting…
 *        [schema] … additive / no destructive SQL / drift summary
 *
 * Hard boundaries (coordinator scope for #1090):
 *   - Never writes to a pin branch (`ata/release`, `release`, …)
 *   - Never promotes Production
 *   - Refuses to treat a resolved Production protected host as a rehearsal DB
 *   - Preview deploy only; cleanup is still operator-owned (§5 of ata-upgrade.md)
 *
 * Usage:
 *   node scripts/rehearse-install-upgrade.mjs ata <target-sha>
 *   node scripts/rehearse-install-upgrade.mjs conference-os-ata <target-sha> --name upgrade-2026-08-08
 *   node scripts/rehearse-install-upgrade.mjs ata <sha> --dry-run
 *   node scripts/rehearse-install-upgrade.mjs ata <sha> --skip-push   # branch already on origin
 *   node scripts/rehearse-install-upgrade.mjs ata <sha> --logs-only <deployment-url>
 *
 * Design: docs/release-architecture/staged-promotion-pipeline.md stage 2
 * Ops: docs/runbooks/ata-upgrade.md, docs/runbooks/pinned-install-promotion.md
 * Parent: #462 / #464 / ADR-001 (#1037)
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  matchesProtectedDatabaseHost,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts.mjs";
import {
  loadInstallMap,
  getInstallConfig,
  extractDatabaseHostname,
  resolveDeploymentDatabaseUrl,
  parseArgs as parseResolveArgs,
} from "./resolve-deployment-database-url.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SCOPE = "the-aie";
const DEFAULT_MAP_PATH = path.join(REPO_ROOT, "config", "install-database-map.json");

/** Build-log signals that define a successful rehearsal (ata-upgrade.md §2). */
export const SAFETY_SIGNALS = Object.freeze({
  databaseEnvIsolation: {
    id: "database-env-isolation",
    // build.mjs / hardening-pass emit this exact success line (or close variants).
    ok: /\[database-env-isolation\][^\n]*Non-production environments are not targeting a protected Production host/i,
    bad: /\[database-env-isolation\][^\n]*(refusing|error|fail|protected Production host)/i,
  },
  schemaScan: {
    id: "schema",
    okNoDestructive: /\[schema\][^\n]*(no destructive SQL|Scanned \d+ migration)/i,
    okMatch: /\[schema\][^\n]*(Database already matches|database matches prisma\/schema\.prisma)/i,
    okAdditive: /\[schema\][^\n]*pending additive/i,
    // Do not match the success phrase "no destructive SQL".
    bad: /\[schema\][^\n]*(Refusing (destructive|non-additive)|Refusing non-additive|destructive SQL in committed|unknown schema drift)/i,
  },
});

const SLUG_ALIASES = Object.freeze({
  ata: "conference-os-ata",
  demo: "conference-os-demo",
  canonical: "conference-os-vercel",
  production: "conference-os-vercel",
  flagship: "conference-os-vercel",
});

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const out = {
    install: null,
    targetSha: null,
    name: null,
    dryRun: false,
    skipPush: false,
    logsOnly: null,
    scope: DEFAULT_SCOPE,
    mapPath: DEFAULT_MAP_PATH,
    waitMs: 12 * 60 * 1000,
    help: false,
    json: false,
  };

  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--skip-push") out.skipPush = true;
    else if (a === "--json") out.json = true;
    else if (a === "--name") out.name = need(argv, ++i, a);
    else if (a === "--logs-only") out.logsOnly = need(argv, ++i, a);
    else if (a === "--scope") out.scope = need(argv, ++i, a);
    else if (a === "--map") out.mapPath = need(argv, ++i, a);
    else if (a === "--wait-ms") out.waitMs = Number(need(argv, ++i, a));
    else if (a.startsWith("--name=")) out.name = a.slice("--name=".length);
    else if (a.startsWith("--logs-only=")) out.logsOnly = a.slice("--logs-only=".length);
    else if (a.startsWith("-")) throw new Error(`Unknown flag: ${a}`);
    else positional.push(a);
  }

  if (positional[0]) out.install = positional[0];
  if (positional[1]) out.targetSha = positional[1];
  if (positional.length > 2) {
    throw new Error(`Unexpected arguments: ${positional.slice(2).join(" ")}`);
  }
  if (Number.isNaN(out.waitMs) || out.waitMs < 0) {
    throw new Error("--wait-ms must be a non-negative number");
  }
  return out;
}

function need(argv, i, flag) {
  if (i >= argv.length || String(argv[i]).startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return argv[i];
}

/**
 * Resolve install slug / project name to the Vercel project key in the map.
 * @param {string} input
 * @param {ReturnType<typeof loadInstallMap>} map
 */
export function resolveInstallKey(input, map) {
  if (!input) throw new Error("install is required");
  const raw = String(input).trim();
  if (map.installs[raw]) return raw;
  const alias = SLUG_ALIASES[raw.toLowerCase()];
  if (alias && map.installs[alias]) return alias;
  for (const [key, cfg] of Object.entries(map.installs)) {
    if (cfg.slug === raw || cfg.slug === raw.toLowerCase()) return key;
  }
  throw new Error(
    `Unknown install "${raw}". Known: ${Object.keys(map.installs).join(", ")} (aliases: ${Object.keys(SLUG_ALIASES).join(", ")})`,
  );
}

/**
 * Preview branch name for this install + rehearsal name.
 * @param {{ branchPrefix?: string | null, slug?: string }} install
 * @param {string} name
 */
export function previewBranchName(install, name) {
  const safe = String(name)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!safe) throw new Error("rehearsal name is empty after sanitizing");
  const prefix = install.branchPrefix;
  if (prefix) {
    // ATA rehearsal names stay under branchPrefix (ata/) so they match the
    // live Ignored Build Step (#1477). That command is a Vercel project
    // setting (`commandForIgnoringBuildStep`), not in this repo: if it
    // changes, this path skips silently with "Canceled by Ignored Build Step".
    // ata-preview-rule:conference-os-ata
    // if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
    if (safe.startsWith(prefix)) return safe;
    return `${prefix}${safe.replace(/^\/+/, "")}`;
  }
  // Canonical / demo: use a dedicated rehearsal prefix so we never push to main/release.
  if (safe.startsWith("rehearse/")) return safe;
  return `rehearse/${safe}`;
}

/**
 * Scan build logs for the defined safety signals.
 * @param {string} logText
 */
export function analyzeBuildLogs(logText) {
  const text = String(logText ?? "");
  const isolationOk = SAFETY_SIGNALS.databaseEnvIsolation.ok.test(text);
  const isolationBad = SAFETY_SIGNALS.databaseEnvIsolation.bad.test(text) && !isolationOk;
  const schemaBad = SAFETY_SIGNALS.schemaScan.bad.test(text);
  const schemaNoDestructive = SAFETY_SIGNALS.schemaScan.okNoDestructive.test(text);
  const schemaMatch =
    SAFETY_SIGNALS.schemaScan.okMatch.test(text) ||
    SAFETY_SIGNALS.schemaScan.okAdditive.test(text);

  const signals = {
    databaseEnvIsolation: isolationOk ? "pass" : isolationBad ? "fail" : "missing",
    schemaNoDestructive: schemaBad ? "fail" : schemaNoDestructive ? "pass" : "missing",
    schemaDrift: schemaBad ? "fail" : schemaMatch ? "pass" : "missing",
  };

  const pass =
    signals.databaseEnvIsolation === "pass" &&
    signals.schemaNoDestructive === "pass" &&
    signals.schemaDrift === "pass";

  return {
    pass,
    signals,
    excerpts: extractExcerpts(text),
  };
}

function extractExcerpts(text) {
  const lines = text.split(/\r?\n/);
  return lines
    .filter((l) => /\[database-env-isolation\]|\[schema\]/i.test(l))
    .slice(0, 40);
}

/**
 * Refuse rehearsal when a candidate DB URL points at protected Production.
 * @param {string | null | undefined} databaseUrl
 * @param {readonly string[]} [hosts]
 */
export function assertRehearsalDatabaseIsNonprod(databaseUrl, hosts = resolveProtectedDatabaseHosts()) {
  if (!databaseUrl) {
    return { ok: true, host: null, reason: "no-url-to-check" };
  }
  const host = extractDatabaseHostname(databaseUrl);
  if (matchesProtectedDatabaseHost(host, hosts)) {
    return {
      ok: false,
      host,
      reason: `Refusing rehearsal against protected Production host (${host}). Preview-clone or nonprod only.`,
    };
  }
  return { ok: true, host, reason: null };
}

function have(bin) {
  return spawnSync("which", [bin], { stdio: "ignore" }).status === 0;
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    timeout: opts.timeout ?? 120_000,
    env: opts.env ?? process.env,
    cwd: opts.cwd ?? REPO_ROOT,
  });
}

function shortSha(sha) {
  return String(sha).slice(0, 12);
}

function defaultRehearsalName(targetSha) {
  const day = new Date().toISOString().slice(0, 10);
  return `upgrade-${day}-${shortSha(targetSha)}`;
}

/**
 * @param {string} deploymentRef
 * @param {{ scope: string }} opts
 */
export function fetchDeploymentLogs(deploymentRef, opts) {
  const args = ["inspect", deploymentRef, "--logs"];
  if (opts.scope) args.push("--scope", opts.scope);
  // logs go to stderr/stdout mixed; capture both via shell-less spawn
  const result = spawnSync("vercel", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
    env: process.env,
  });
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.status !== 0 && !text.includes("[schema]")) {
    throw new Error(
      `vercel inspect --logs failed (exit ${result.status}): ${text.slice(0, 400)}`,
    );
  }
  return text;
}

function printHelp() {
  console.log(`Usage:
  node scripts/rehearse-install-upgrade.mjs <install> <target-sha> [options]
  node scripts/rehearse-install-upgrade.mjs <install> <target-sha> --logs-only <deployment-url>

Install: ata | demo | canonical | conference-os-ata | conference-os-demo | conference-os-vercel

Options:
  --name <slug>       Preview branch suffix (default: upgrade-YYYY-MM-DD-<sha>)
  --dry-run           Print the plan only; no git push, no deploy
  --skip-push         Do not push the preview branch (already on origin)
  --logs-only <ref>   Only scan an existing deployment's build logs
  --wait-ms N         Max wait for deployment READY (default 12m)
  --scope <team>      Vercel scope (default ${DEFAULT_SCOPE})
  --json              Machine-readable report

Safety:
  Never advances a pin branch. Never targets Production.
  Refuses if the install's preview Neon host matches a protected Production marker.

See docs/runbooks/tenant-upgrade-pipeline.md and docs/runbooks/ata-upgrade.md.`);
}

/**
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2), deps = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    return 1;
  }
  if (opts.help) {
    printHelp();
    return 0;
  }

  const map = deps.loadMap ? deps.loadMap() : loadInstallMap(opts.mapPath);

  if (opts.logsOnly) {
    let logs;
    try {
      logs = deps.fetchLogs
        ? deps.fetchLogs(opts.logsOnly)
        : fetchDeploymentLogs(opts.logsOnly, { scope: opts.scope });
    } catch (err) {
      console.error(`✗ ${err.message}`);
      return 1;
    }
    const analysis = analyzeBuildLogs(logs);
    if (opts.json) {
      console.log(JSON.stringify({ deployment: opts.logsOnly, analysis }, null, 2));
    } else {
      printAnalysis(analysis, opts.logsOnly);
    }
    return analysis.pass ? 0 : 2;
  }

  if (!opts.install || !opts.targetSha) {
    printHelp();
    return 1;
  }

  let installKey;
  try {
    installKey = resolveInstallKey(opts.install, map);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    return 1;
  }
  const install = getInstallConfig(map, installKey);
  const name = opts.name || defaultRehearsalName(opts.targetSha);
  let branch;
  try {
    branch = previewBranchName(install, name);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    return 1;
  }

  // Resolve the preview DB we *expect* the deploy to use and refuse Production.
  let dbCheck = { ok: true, host: null, reason: "skipped" };
  try {
    const resolveOpts = parseResolveArgs([
      "--project",
      installKey,
      "--branch",
      branch,
      "--target",
      "preview",
      "--map",
      opts.mapPath,
    ]);
    const resolved = deps.resolveDb
      ? deps.resolveDb(resolveOpts)
      : resolveDeploymentDatabaseUrl(resolveOpts);
    dbCheck = assertRehearsalDatabaseIsNonprod(resolved.databaseUrl);
    if (!dbCheck.ok) {
      console.error(`✗ ${dbCheck.reason}`);
      return 1;
    }
  } catch (err) {
    // Resolution can fail when neonctl is offline; continue with a warning in dry-run,
    // fail closed for real deploys so we never shoot Production by accident.
    if (!opts.dryRun) {
      console.error(
        `✗ Could not preflight preview DATABASE_URL (${err.message}). ` +
          `Refusing to deploy without a nonprod host check. Use --dry-run to plan only.`,
      );
      return 1;
    }
    console.error(`⚠ Preview DB preflight skipped (dry-run): ${err.message}`);
  }

  const plan = {
    install: installKey,
    pinBranch: install.pinBranch,
    previewBranch: branch,
    targetSha: opts.targetSha,
    vercelProject: install.vercelProject,
    previewDbHost: dbCheck.host,
    steps: [
      `git fetch origin`,
      `create/update local branch ${branch} at ${opts.targetSha}`,
      opts.skipPush ? `(skip push)` : `git push origin HEAD:refs/heads/${branch}`,
      `vercel deploy --yes on project ${install.vercelProject} (Preview only)`,
      `wait for READY (≤ ${opts.waitMs}ms)`,
      `scan logs for [database-env-isolation] + [schema] signals`,
      `operator cleanup: delete Preview deployment + Neon branch clone (ata-upgrade.md §5)`,
    ],
    never: [
      `fast-forward ${install.pinBranch ?? "(pin branch)"}`,
      "Production promote",
      "seed --apply against Production",
    ],
  };

  if (opts.dryRun) {
    if (opts.json) console.log(JSON.stringify({ dryRun: true, plan }, null, 2));
    else {
      console.log("DRY RUN — no git push, no deploy\n");
      console.log(JSON.stringify(plan, null, 2));
    }
    return 0;
  }

  if (!have("git") || !have("vercel")) {
    console.error("✗ git and vercel CLIs are required for a live rehearsal.");
    return 1;
  }

  // Resolve target SHA to a full object name when possible.
  let sha = opts.targetSha;
  try {
    sha = run("git", ["rev-parse", opts.targetSha]).trim();
  } catch {
    console.error(`✗ Cannot resolve target SHA: ${opts.targetSha}`);
    return 1;
  }

  if (!opts.skipPush) {
    try {
      run("git", ["fetch", "origin"]);
      // Push exact SHA to the preview branch without checking it out in this worktree.
      run("git", ["push", "origin", `${sha}:refs/heads/${branch}`]);
      console.error(`✓ pushed ${shortSha(sha)} → origin/${branch}`);
    } catch (err) {
      console.error(`✗ git push failed: ${err.message ?? err}`);
      console.error(
        "  Hint: for ATA, the branch must start with ata/ (Ignored Build Step).",
      );
      return 1;
    }
  }

  // Deploy via a temporary worktree so we never dirty this lane, and always
  // target the install's Vercel project (not the shared checkout's link).
  const tmp = mkdtempSync(path.join(os.tmpdir(), "cos-rehearse-"));
  let deploymentUrl = null;
  try {
    run("git", ["worktree", "add", "--detach", tmp, sha], { timeout: 120_000 });
    // Bind via link --project in this cwd, then deploy. Do not pass --project
    // to deploy: Vercel CLI v50.x (fleet unpinned) rejects it as unknown;
    // -p on deploy is --public, not a project id.
    run(
      "vercel",
      [
        "link",
        "--yes",
        "--project",
        install.vercelProject,
        "--scope",
        opts.scope,
      ],
      { cwd: tmp, timeout: 120_000 },
    );
    const deployOut = run(
      "vercel",
      ["deploy", "--yes", "--scope", opts.scope],
      { cwd: tmp, timeout: Math.max(opts.waitMs, 120_000) },
    );
    // Last non-empty line that looks like a deployment URL.
    const lines = deployOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    deploymentUrl =
      [...lines].reverse().find((l) => /vercel\.app/.test(l)) ?? lines.at(-1) ?? null;
    console.error(`✓ deploy triggered: ${deploymentUrl}`);
  } catch (err) {
    console.error(`✗ vercel deploy failed: ${err.message ?? err}`);
    console.error(
      "  If GitHub webhooks are delayed, this CLI path is the documented workaround (ata-upgrade.md §2).",
    );
    return 1;
  } finally {
    try {
      run("git", ["worktree", "remove", "--force", tmp], { timeout: 60_000 });
    } catch {
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  if (!deploymentUrl) {
    console.error("✗ Deploy finished but no deployment URL was parsed from vercel output.");
    return 1;
  }

  // Wait briefly then fetch logs (deploy --yes already waits for build on many plans).
  let logs;
  try {
    if (deps.wait) await deps.wait(5_000);
    else await new Promise((r) => setTimeout(r, 5_000));
    logs = deps.fetchLogs
      ? deps.fetchLogs(deploymentUrl)
      : fetchDeploymentLogs(deploymentUrl, { scope: opts.scope });
  } catch (err) {
    console.error(`✗ Failed to read build logs: ${err.message}`);
    console.error(`  Inspect manually: vercel inspect ${deploymentUrl} --logs --scope ${opts.scope}`);
    return 1;
  }

  const analysis = analyzeBuildLogs(logs);
  const report = {
    install: installKey,
    previewBranch: branch,
    targetSha: sha,
    deploymentUrl,
    previewDbHost: dbCheck.host,
    analysis,
    plan,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printAnalysis(analysis, deploymentUrl);
    console.error(`  branch=${branch} sha=${shortSha(sha)} host=${dbCheck.host ?? "?"}`);
    console.error(
      "  Cleanup when done: delete the Preview deployment and its Neon branch clone (ata-upgrade.md §5).",
    );
  }

  return analysis.pass ? 0 : 2;
}

function printAnalysis(analysis, ref) {
  const mark = analysis.pass ? "✓" : "✗";
  console.log(`${mark} Rehearsal safety signals for ${ref}`);
  for (const [k, v] of Object.entries(analysis.signals)) {
    const m = v === "pass" ? "✓" : v === "fail" ? "✗" : "?";
    console.log(`  ${m} ${k}: ${v}`);
  }
  if (analysis.excerpts?.length) {
    console.log("  Log excerpts:");
    for (const line of analysis.excerpts.slice(0, 12)) {
      console.log(`    ${line}`);
    }
  }
  if (!analysis.pass) {
    console.log(
      "  Fix forward on a branch; do not promote. See staged-promotion-pipeline.md stage 2.",
    );
  }
}

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main().then((code) => process.exit(code ?? 0));
}
