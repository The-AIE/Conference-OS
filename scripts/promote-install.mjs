#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Promote-interface stub for a pinned install (#1090 / #462).
 *
 * Contract only. This script never advances a pin branch and never triggers a
 * Production deployment. The actual write remains the manual, documented step
 * in docs/runbooks/pinned-install-promotion.md (empty marker commit +
 * force-with-lease push to <install>/release).
 *
 * What it DOES:
 *   - Validates inputs against the #462 interface contract
 *   - Checks the freeze-window signal (scripts/check-freeze-window.mjs)
 *   - Prints a dry-run plan (rehearsal ref, pin move, rollback pin)
 *   - Refuses any non-dry-run execution path in this scaffolding pass
 *
 * Interface (from staged-promotion-pipeline.md):
 *   Inputs:  site, targetVersion, dryRun, schemaChecklistPath?, freezeOverride?, authorizer?
 *   Outputs: plan, rehearsalResult, freezeState, promoteResult, rollbackPin
 *
 * Usage:
 *   node scripts/promote-install.mjs --site ata --target v0.1.21 --dry-run
 *   node scripts/promote-install.mjs --site conference-os-ata --target 3afd40a --dry-run
 *   node scripts/promote-install.mjs --site ata --target v0.1.21 --dry-run --json
 *
 * Parents: #462, #464, ADR-001 (#1037). Runbook: docs/runbooks/tenant-upgrade-pipeline.md
 */

import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadInstallMap, getInstallConfig } from "./resolve-deployment-database-url.mjs";
import {
  evaluateFreezeState,
  listFreezeIssues,
  FREEZE_LABEL,
  DEFAULT_REPO,
} from "./check-freeze-window.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MAP_PATH = path.join(REPO_ROOT, "config", "install-database-map.json");

const SLUG_ALIASES = Object.freeze({
  ata: "conference-os-ata",
  demo: "conference-os-demo",
  canonical: "conference-os-vercel",
  production: "conference-os-vercel",
  flagship: "conference-os-vercel",
});

/**
 * @typedef {object} PromoteInputs
 * @property {string} site              Deploy target id (Phase A: production; Phase B: install slug)
 * @property {string} targetVersion     Exact semver tag vX.Y.Z or immutable SHA already on release
 * @property {boolean} dryRun           If true: plan only — no pin advance
 * @property {string | null} [schemaChecklistPath]
 * @property {boolean} [freezeOverride]
 * @property {string | null} [authorizer]
 */

/**
 * @typedef {object} PromoteOutputs
 * @property {object} plan
 * @property {object | null} rehearsalResult
 * @property {"clear"|"active"|"overridden"} freezeState
 * @property {"skipped"|"advanced"|"failed"|"refused"} promoteResult
 * @property {string | null} rollbackPin
 * @property {string[]} refusals
 */

/**
 * @param {string[]} argv
 * @returns {PromoteInputs & { json: boolean, help: boolean, mapPath: string, repo: string }}
 */
export function parseArgs(argv) {
  const out = {
    site: null,
    targetVersion: null,
    dryRun: false,
    schemaChecklistPath: null,
    freezeOverride: false,
    authorizer: null,
    json: false,
    help: false,
    mapPath: DEFAULT_MAP_PATH,
    repo: DEFAULT_REPO,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--json") out.json = true;
    else if (a === "--dry-run" || a === "--dryRun") out.dryRun = true;
    else if (a === "--freeze-override" || a === "--freezeOverride") out.freezeOverride = true;
    else if (a === "--site") out.site = need(argv, ++i, a);
    else if (a === "--target" || a === "--targetVersion")
      out.targetVersion = need(argv, ++i, a);
    else if (a === "--checklist" || a === "--schemaChecklistPath")
      out.schemaChecklistPath = need(argv, ++i, a);
    else if (a === "--authorizer") out.authorizer = need(argv, ++i, a);
    else if (a === "--map") out.mapPath = need(argv, ++i, a);
    else if (a === "--repo") out.repo = need(argv, ++i, a);
    else if (a.startsWith("--site=")) out.site = a.slice("--site=".length);
    else if (a.startsWith("--target=")) out.targetVersion = a.slice("--target=".length);
    else if (a.startsWith("-")) throw new Error(`Unknown flag: ${a}`);
    else throw new Error(`Unexpected argument: ${a}`);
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
 * Validate the #462 invariants that this stub can check without writing.
 * @param {PromoteInputs} inputs
 * @param {{ installKey: string, install: any }} ctx
 * @returns {string[]} refusals
 */
export function validatePromoteInputs(inputs, ctx) {
  const refusals = [];
  if (!inputs.site) refusals.push("site is required");
  if (!inputs.targetVersion) refusals.push("targetVersion is required");
  if (inputs.targetVersion) {
    const v = inputs.targetVersion.trim();
    if (v === "latest" || v === "main" || v === "stable" || v === "next") {
      refusals.push(
        `targetVersion must be an exact tag or SHA — refusing floating ref "${v}"`,
      );
    }
    if (/^[\^~>=]/.test(v) || v.includes("x") && /^v?\d/.test(v)) {
      // rough range detection: ^1.2.3, ~1.2, >=1
      if (/^[\^~>=]/.test(v)) {
        refusals.push(`targetVersion must be exact, not a range (${v})`);
      }
    }
  }
  if (inputs.freezeOverride && !inputs.authorizer) {
    refusals.push("freezeOverride requires authorizer");
  }
  if (!inputs.dryRun) {
    refusals.push(
      "automated pin advance is out of scope for #1090 — re-run with --dry-run and perform the write via docs/runbooks/pinned-install-promotion.md",
    );
  }
  if (ctx.install && !ctx.install.pinBranch) {
    refusals.push(
      `install ${ctx.installKey} has no pinBranch in the install map (demo continuous deploys are not pin-promoted)`,
    );
  }
  return refusals;
}

/**
 * Build the promote plan document (never executes it).
 * @param {PromoteInputs} inputs
 * @param {{ installKey: string, install: any, freeze: ReturnType<typeof evaluateFreezeState>, currentPin?: string | null, targetResolved?: string | null }} ctx
 * @returns {PromoteOutputs}
 */
export function buildPromotePlan(inputs, ctx) {
  const refusals = validatePromoteInputs(inputs, ctx);
  const freezeState = ctx.freeze.state;
  if (ctx.freeze.freezeActive && !ctx.freeze.overridden && !inputs.freezeOverride) {
    refusals.push(
      `freeze window active (label ${FREEZE_LABEL}); pass --freeze-override --authorizer <who> only for HOTFIX-now`,
    );
  }

  const pinBranch = ctx.install?.pinBranch ?? null;
  const plan = {
    site: inputs.site,
    installKey: ctx.installKey,
    vercelProject: ctx.install?.vercelProject ?? null,
    pinBranch,
    targetVersion: inputs.targetVersion,
    targetResolved: ctx.targetResolved ?? null,
    currentPin: ctx.currentPin ?? null,
    steps: [
      "Confirm rehearsal passed (scripts/rehearse-install-upgrade.mjs)",
      "Confirm freeze clear (or HOTFIX-now + authorizer)",
      "If schema delta: complete docs/release-architecture/migration-safety-checklist.md",
      pinBranch
        ? `MANUAL: advance pin branch ${pinBranch} per docs/runbooks/pinned-install-promotion.md`
        : "MANUAL: no pin branch configured for this install",
      "Watch Vercel Production deployment → READY",
      "Verify /api/status version matches deployed SHA (actual SHA, not CORE_VERSION pin)",
      "Keep previous pin ready for rollback",
    ],
    dryRun: true,
  };

  /** @type {PromoteOutputs} */
  const out = {
    plan,
    rehearsalResult: null,
    freezeState,
    promoteResult: refusals.length ? "refused" : "skipped",
    rollbackPin: ctx.currentPin ?? null,
    refusals,
  };
  return out;
}

function have(bin) {
  return spawnSync("which", [bin], { stdio: "ignore" }).status === 0;
}

function resolveInstallKey(input, map) {
  if (map.installs[input]) return input;
  const alias = SLUG_ALIASES[String(input).toLowerCase()];
  if (alias && map.installs[alias]) return alias;
  for (const [key, cfg] of Object.entries(map.installs)) {
    if (cfg.slug === input) return key;
  }
  throw new Error(`Unknown site/install: ${input}`);
}

function tryGit(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: REPO_ROOT,
      timeout: 30_000,
    }).trim();
  } catch {
    return null;
  }
}

function printHelp() {
  console.log(`Usage:
  node scripts/promote-install.mjs --site <install> --target <vX.Y.Z|sha> --dry-run

#462 interface stub — never writes a pin branch. Real promote stays manual:
  docs/runbooks/pinned-install-promotion.md

Options:
  --site <id>           ata | demo | canonical | conference-os-ata | …
  --target <version>    Exact tag (v0.1.21) or SHA already on origin/release
  --dry-run             Required in this scaffolding pass
  --checklist <path>    Optional #460 checklist evidence path
  --freeze-override     HOTFIX-now only; requires --authorizer
  --authorizer <who>    Who authorized freeze override
  --json                Machine-readable PromoteOutputs

Exit codes:
  0  plan printed (dry-run skipped / ready for manual step)
  2  refused (freeze active, bad inputs, missing pin)
  1  error`);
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
  if (!opts.site || !opts.targetVersion) {
    printHelp();
    return 1;
  }

  // dryRun defaults false in parseArgs — force operator to pass --dry-run explicitly
  // so a bare invoke cannot look like a silent promote.
  if (!opts.dryRun) {
    console.error(
      "✗ This scaffolding only supports --dry-run. " +
        "Automated pin writes are out of scope (#1090). " +
        "See docs/runbooks/pinned-install-promotion.md for the manual promote.",
    );
    return 2;
  }

  const map = deps.loadMap ? deps.loadMap() : loadInstallMap(opts.mapPath);
  let installKey;
  try {
    installKey = resolveInstallKey(opts.site, map);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    return 1;
  }
  const install = getInstallConfig(map, installKey);

  let freezeIssues = [];
  try {
    freezeIssues = deps.listFreezeIssues
      ? deps.listFreezeIssues()
      : have("gh")
        ? listFreezeIssues({ repo: opts.repo, label: FREEZE_LABEL })
        : [];
    if (!have("gh") && !deps.listFreezeIssues) {
      console.error("⚠ gh not available — freeze check skipped (treating as clear for plan only).");
    }
  } catch (err) {
    console.error(`✗ freeze check failed: ${err.message}`);
    return 1;
  }

  const freeze = evaluateFreezeState(freezeIssues, {
    label: FREEZE_LABEL,
    override: opts.freezeOverride,
    authorizer: opts.authorizer,
  });

  const pinBranch = install.pinBranch;
  const currentPin = pinBranch
    ? tryGit(["rev-parse", "--short", `origin/${pinBranch}`]) ||
      tryGit(["rev-parse", "--short", pinBranch])
    : null;
  const targetResolved =
    tryGit(["rev-parse", opts.targetVersion]) ||
    tryGit(["rev-parse", `origin/${opts.targetVersion}`]);

  const outputs = buildPromotePlan(opts, {
    installKey,
    install,
    freeze,
    currentPin,
    targetResolved,
  });

  if (opts.json) {
    console.log(JSON.stringify({ inputs: opts, freeze, outputs }, null, 2));
  } else {
    console.log(`Promote plan (DRY RUN / stub) — site=${opts.site} target=${opts.targetVersion}`);
    console.log(`  install: ${installKey} (${install.vercelProject})`);
    console.log(`  pin branch: ${pinBranch ?? "(none)"}`);
    console.log(`  current pin: ${currentPin ?? "(unknown)"}`);
    console.log(`  target resolved: ${targetResolved ?? "(unresolved locally)"}`);
    console.log(`  freeze: ${freeze.state} — ${freeze.message}`);
    console.log("  steps:");
    for (const step of outputs.plan.steps) console.log(`    - ${step}`);
    if (outputs.refusals.length) {
      console.log("  refusals:");
      for (const r of outputs.refusals) console.log(`    ✗ ${r}`);
    } else {
      console.log(
        "  ✓ Plan is valid for manual execution. Advance the pin by hand per pinned-install-promotion.md.",
      );
    }
  }

  if (outputs.promoteResult === "refused") return 2;
  return 0;
}

const isMain =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main().then((code) => process.exit(code ?? 0));
}
