#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve the actual DATABASE_URL used by a Vercel deployment's build (#1090).
 *
 * Why this exists: the 2026-08-06 ATA upgrade rehearsal burned wall-clock on
 * three distinct credential-resolution failures:
 *   1. Production DATABASE_URL is type=sensitive → `vercel env pull` writes an
 *      empty value (key present, no secret).
 *   2. Preview DATABASE_URL is also sensitive on Marketplace-integrated
 *      projects → same empty pull.
 *   3. CLI-triggered deploys (`vercel deploy`) never register a pullable
 *      git-branch-scoped env override, so `--git-branch=` pulls nothing useful.
 *
 * This script does NOT use `vercel env pull` as the source of truth. It:
 *   - Identifies the deployment (id / URL / project+branch) via `vercel inspect`
 *   - Maps the Vercel project → Neon project via config/install-database-map.json
 *   - Fetches a connection string via neonctl (or NEON_API_KEY) for the correct
 *     Neon branch (production main, shared preview main, or preview/<git-branch>
 *     when a per-deployment clone exists)
 *
 * Read-only. Never applies migrations, never writes env vars, never touches
 * pin branches. Prints the URL to stdout by default (so it can be exported);
 * use --host-only / --json for safer operator output.
 *
 * Usage:
 *   node scripts/resolve-deployment-database-url.mjs dpl_…
 *   node scripts/resolve-deployment-database-url.mjs https://….vercel.app
 *   node scripts/resolve-deployment-database-url.mjs --project conference-os-ata --branch ata/upgrade-preview
 *   node scripts/resolve-deployment-database-url.mjs --project conference-os-ata --target production
 *   node scripts/resolve-deployment-database-url.mjs dpl_… --host-only
 *   node scripts/resolve-deployment-database-url.mjs dpl_… --json
 *   node scripts/resolve-deployment-database-url.mjs dpl_… --export SHELL_VAR
 *
 * Parent design: #462 / #464 / ADR-001 (#1037). Ops baseline: docs/runbooks/ata-upgrade.md.
 * Operator runbook: docs/runbooks/tenant-upgrade-pipeline.md.
 */

import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";

import { matchesProtectedDatabaseHost } from "./protected-database-hosts.mjs";
import {
  extractDatabaseConnectionTargets,
  extractDatabaseHostname,
  productionFingerprintsForGuard,
} from "./database-env-guard.mjs";

// extractDatabaseHostname is the single-hostname driver/authority view
// (`host=` wins over the URL authority). It does not surface hostaddr
// or options=endpoint=/project=. isProtectedDatabaseUrl inspects every
// host-bearing field so those selectors cannot hide Production.
export { extractDatabaseHostname };

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MAP_PATH = path.join(REPO_ROOT, "config", "install-database-map.json");
const DEFAULT_SCOPE = "the-aie";

/* ------------------------------------------------------------------ parsing */

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const out = {
    ref: null,
    project: null,
    branch: null,
    target: null,
    scope: DEFAULT_SCOPE,
    mapPath: DEFAULT_MAP_PATH,
    hostOnly: false,
    json: false,
    exportName: null,
    pooled: true,
    neonProjectId: null,
    neonBranch: null,
    help: false,
    allowProtected: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--json") out.json = true;
    else if (a === "--host-only") out.hostOnly = true;
    else if (a === "--unpooled") out.pooled = false;
    else if (a === "--allow-protected") out.allowProtected = true;
    else if (a === "--project" || a === "-p") out.project = need(argv, ++i, a);
    else if (a === "--branch" || a === "-b" || a === "--git-branch")
      out.branch = need(argv, ++i, a);
    else if (a === "--target") out.target = need(argv, ++i, a).toLowerCase();
    else if (a === "--scope" || a === "-S") out.scope = need(argv, ++i, a);
    else if (a === "--export") out.exportName = need(argv, ++i, a);
    else if (a === "--neon-project-id") out.neonProjectId = need(argv, ++i, a);
    else if (a === "--neon-branch") out.neonBranch = need(argv, ++i, a);
    else if (a.startsWith("--project=")) out.project = a.slice("--project=".length);
    else if (a.startsWith("--branch=")) out.branch = a.slice("--branch=".length);
    else if (a.startsWith("--target="))
      out.target = a.slice("--target=".length).toLowerCase();
    else if (a.startsWith("--scope=")) out.scope = a.slice("--scope=".length);
    else if (a.startsWith("--export=")) out.exportName = a.slice("--export=".length);
    else if (a.startsWith("-")) {
      throw new Error(`Unknown flag: ${a}`);
    } else if (!out.ref) {
      out.ref = a;
    } else {
      throw new Error(`Unexpected argument: ${a}`);
    }
  }

  if (out.target && !["production", "preview", "development"].includes(out.target)) {
    throw new Error(`--target must be production|preview|development, got ${out.target}`);
  }

  return out;
}

function need(argv, i, flag) {
  if (i >= argv.length || String(argv[i]).startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return argv[i];
}

/* --------------------------------------------------------------- map / host */

/**
 * @param {string} mapPath
 */
export function loadInstallMap(mapPath = DEFAULT_MAP_PATH) {
  const raw = resolveOperatorIdentifiers(JSON.parse(readFileSync(mapPath, "utf8")));
  if (!raw?.installs || typeof raw.installs !== "object") {
    throw new Error(`Install map missing installs object: ${mapPath}`);
  }
  return raw;
}

/**
 * @param {ReturnType<typeof loadInstallMap>} map
 * @param {string} vercelProject
 */
export function getInstallConfig(map, vercelProject) {
  const cfg = map.installs[vercelProject];
  if (!cfg) {
    const known = Object.keys(map.installs).join(", ");
    throw new Error(
      `Unknown Vercel project "${vercelProject}". Known: ${known}. Pass --neon-project-id and --neon-branch to override.`,
    );
  }
  return cfg;
}

/**
 * Branch prefixes (without the trailing slash) that installs in the map declare.
 *
 * @param {ReturnType<typeof loadInstallMap> | null} map
 * @returns {string[]}
 */
function installBranchPrefixes(map) {
  let installs;
  try {
    installs = (map ?? loadInstallMap()).installs;
  } catch {
    return [];
  }
  const prefixes = new Set();
  for (const install of Object.values(installs ?? {})) {
    const prefix = String(install?.branchPrefix ?? "").trim().replace(/\/+$/, "");
    if (prefix) prefixes.add(prefix);
  }
  return [...prefixes];
}

/**
 * Parse a git branch from Vercel branch aliases like
 * `conference-os-vercel-git-ata-release-the-aie.vercel.app`.
 * Vercel flattens `/` to `-` in the alias slug, so recovery is best-effort —
 * prefer an explicit --branch when available.
 *
 * @param {string[] | undefined | null} aliases
 * @param {string | null} [projectName]
 * @param {ReturnType<typeof loadInstallMap> | null} [map]
 * @returns {string | null}
 */
export function parseGitBranchFromAliases(aliases, projectName = null, map = null) {
  if (!aliases?.length) return null;
  // Install branch prefixes come from the committed install map, so
  // no install name is hardcoded here.
  const prefixes = installBranchPrefixes(map);
  for (const alias of aliases) {
    const host = String(alias)
      .replace(/^https?:\/\//, "")
      .split("/")[0];
    // …-git-<branch-slug>-the-aie.vercel.app  OR  …-git-<branch-slug>.vercel.app
    const m = host.match(/-git-(.+?)(?:-the-aie)?\.vercel\.app$/i);
    if (!m) continue;
    let slug = m[1];
    // Drop trailing team slug if still present (older shapes).
    if (slug.endsWith("-the-aie")) slug = slug.slice(0, -"-the-aie".length);
    if (!slug) continue;
    // A slug that starts with an install's branch prefix keeps one slash after
    // it: <prefix>-upgrade-preview → <prefix>/upgrade-preview.
    for (const prefix of prefixes) {
      const hyphenated = `${prefix.replace(/\//g, "-")}-`;
      if (slug.startsWith(hyphenated)) {
        return `${prefix}/${slug.slice(hyphenated.length)}`;
      }
    }
    // release stays release; feat-foo stays feat/foo only when a known prefix
    if (slug.startsWith("feat-")) return slug.replace(/^feat-/, "feat/");
    if (slug.startsWith("docs-")) return slug.replace(/^docs-/, "docs/");
    if (slug.startsWith("fix-")) return slug.replace(/^fix-/, "fix/");
    if (slug.startsWith("chore-")) return slug.replace(/^chore-/, "chore/");
    if (slug === "release" || slug === "main") return slug;
    return slug;
  }
  return null;
}

/**
 * Choose which Neon project+branch to query for a deployment.
 *
 * @param {{ neon: { production: object, preview: object } }} install
 * @param {{ target: string, gitBranch: string | null, neonBranchNames?: string[] }} opts
 */
export function selectNeonTarget(install, opts) {
  const target = opts.target === "production" ? "production" : "preview";
  const scope = install.neon[target] ?? install.neon.preview;
  if (!scope?.projectId) {
    throw new Error(`Install map missing neon.${target}.projectId`);
  }

  const prefix = scope.previewBranchPrefix ?? "preview/";
  const candidates = [];

  if (opts.gitBranch && target !== "production") {
    candidates.push(`${prefix}${opts.gitBranch}`);
    // Some integrations use the raw branch name without the preview/ prefix.
    candidates.push(opts.gitBranch);
  }

  // Prefer an exact match against live Neon branches when provided.
  const names = opts.neonBranchNames ?? null;
  if (names?.length && candidates.length) {
    for (const c of candidates) {
      if (names.includes(c)) {
        return {
          projectId: scope.projectId,
          projectName: scope.projectName ?? null,
          branch: c,
          strategy: "neon-preview-branch",
          target,
        };
      }
    }
  } else if (candidates.length && !names) {
    // Without a live list, still try the primary preview-branch candidate first
    // (caller may fail and fall back).
    return {
      projectId: scope.projectId,
      projectName: scope.projectName ?? null,
      branch: candidates[0],
      strategy: "neon-preview-branch-assumed",
      target,
    };
  }

  return {
    projectId: scope.projectId,
    projectName: scope.projectName ?? null,
    branch: scope.branch || "main",
    strategy: target === "production" ? "neon-production-branch" : "neon-preview-default",
    target,
  };
}

/**
 * Redact password from a postgres URL for logs.
 * @param {string} databaseUrl
 */
export function redactDatabaseUrl(databaseUrl) {
  try {
    const u = new URL(databaseUrl);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "[unparseable-database-url]";
  }
}

// Parser-null and `parseError` fail closed; an unmatched parseable host
// — including an unknown preview endpoint, or an authority/driver pair
// that simply matches no fingerprint — stays unprotected, because this
// function is a denylist. A production fingerprint on any candidate
// (`authorityHost`, `driverHost`, `hostaddr`, `neonEndpoints`) still
// matches.
/**
 * True when any host-bearing field of `databaseUrl` matches a protected
 * production fingerprint (substring, case-insensitive), or when the URL
 * is present-but-unparseable (parser-null / `parseError`).
 *
 * Default `hosts` is `productionFingerprintsForGuard()` — every install
 * production endpoint (including pinBranch: null demo production)
 * unioned with the migrate-deploy set and `PROTECTED_DATABASE_HOSTS`.
 * The migrate-deploy set alone omits demo production; using it here
 * would print that install's full connection string instead of
 * refusing. Callers may still inject an explicit `hosts` list.
 *
 * @param {string | undefined | null} databaseUrl
 * @param {readonly string[]} [hosts]
 */
export function isProtectedDatabaseUrl(
  databaseUrl,
  hosts = productionFingerprintsForGuard(),
) {
  const targets = extractDatabaseConnectionTargets(databaseUrl);
  if (!targets) return Boolean(databaseUrl);
  if (targets.parseError) return true;
  const candidates = [
    targets.authorityHost,
    targets.driverHost,
    targets.hostaddr,
    ...(targets.neonEndpoints ?? []),
  ];
  for (const candidate of candidates) {
    if (matchesProtectedDatabaseHost(candidate, hosts)) {
      return true;
    }
  }
  return false;
}

/* --------------------------------------------------------------- CLI helpers */

function have(bin) {
  return spawnSync("which", [bin], { stdio: "ignore" }).status === 0;
}

/**
 * Inspect a deployment id or URL. Returns a normalized shape.
 * @param {string} ref
 * @param {{ scope: string, execFn?: typeof execFileSync }} opts
 */
export function inspectDeployment(ref, opts) {
  const execFn = opts.execFn ?? execFileSync;
  const args = ["inspect", ref, "--format", "json"];
  if (opts.scope) args.push("--scope", opts.scope);
  let raw;
  try {
    raw = execFn("vercel", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      timeout: 60_000,
      env: process.env,
    });
  } catch (err) {
    const stderr = err?.stderr?.toString?.() ?? err?.message ?? String(err);
    throw new Error(`vercel inspect failed for ${ref}: ${stderr.slice(0, 400)}`);
  }
  // CLI may emit warnings before JSON.
  const start = raw.indexOf("{");
  if (start < 0) throw new Error(`vercel inspect returned no JSON for ${ref}`);
  const data = JSON.parse(raw.slice(start));
  return {
    id: data.id ?? null,
    name: data.name ?? null,
    url: data.url ?? null,
    target: (data.target ?? data.env ?? "preview").toLowerCase(),
    readyState: data.readyState ?? data.state ?? null,
    aliases: data.aliases ?? [],
    meta: data.meta ?? data.gitSource ?? null,
    createdAt: data.createdAt ?? null,
  };
}

/**
 * @param {string} projectId
 * @param {{ orgId?: string | null, execFn?: typeof execFileSync }} opts
 * @returns {string[]}
 */
export function listNeonBranchNames(projectId, opts = {}) {
  const execFn = opts.execFn ?? execFileSync;
  const args = ["branches", "list", "--project-id", projectId, "--output", "json"];
  if (opts.orgId) args.push("--org-id", opts.orgId);
  const raw = execFn("neonctl", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    env: process.env,
  });
  const start = raw.search(/[\[{]/);
  const data = JSON.parse(raw.slice(start));
  const branches = data.branches ?? data;
  return (Array.isArray(branches) ? branches : []).map((b) => b.name).filter(Boolean);
}

/**
 * @param {{ projectId: string, branch: string, orgId?: string | null, databaseName?: string, pooled?: boolean, execFn?: typeof execFileSync }} opts
 */
export function fetchNeonConnectionString(opts) {
  const execFn = opts.execFn ?? execFileSync;
  const args = [
    "connection-string",
    "--project-id",
    opts.projectId,
    "--branch",
    opts.branch,
    "--database-name",
    opts.databaseName || "neondb",
  ];
  if (opts.orgId) args.push("--org-id", opts.orgId);
  if (opts.pooled !== false) args.push("--pooled");
  const raw = execFn("neonctl", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
    env: process.env,
  });
  const url = raw.trim().split(/\s+/).pop();
  if (!url || !url.startsWith("postgres")) {
    throw new Error(
      `neonctl connection-string returned unexpected output for ${opts.projectId}/${opts.branch}`,
    );
  }
  return url;
}

/**
 * Core resolution pipeline (injectable for tests).
 *
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {{
 *   loadMap?: () => any,
 *   inspect?: (ref: string) => any,
 *   listBranches?: (projectId: string) => string[],
 *   connectionString?: (args: any) => string,
 * }} [deps]
 */
export function resolveDeploymentDatabaseUrl(opts, deps = {}) {
  const map = deps.loadMap ? deps.loadMap() : loadInstallMap(opts.mapPath);
  const orgId = map.neonOrgId ?? null;
  const databaseName = map.defaultDatabaseName || "neondb";

  /** @type {any} */
  let deployment = null;
  let project = opts.project;
  let target = opts.target;
  let gitBranch = opts.branch;

  if (opts.ref) {
    deployment = deps.inspect
      ? deps.inspect(opts.ref)
      : inspectDeployment(opts.ref, { scope: opts.scope });
    project = project || deployment.name;
    target = target || deployment.target || "preview";
    if (!gitBranch) {
      gitBranch = parseGitBranchFromAliases(deployment.aliases, deployment.name, map);
    }
  }

  if (!project && !opts.neonProjectId) {
    throw new Error(
      "Provide a deployment id/URL, or --project <vercel-project>, or --neon-project-id.",
    );
  }

  if (!target) {
    // Branch-only resolution defaults to preview (safe default: never assume production).
    target = gitBranch ? "preview" : "preview";
  }

  let neonTarget;
  if (opts.neonProjectId && opts.neonBranch) {
    neonTarget = {
      projectId: opts.neonProjectId,
      projectName: null,
      branch: opts.neonBranch,
      strategy: "explicit-override",
      target,
    };
  } else {
    const install = getInstallConfig(map, project);
    let branchNames = null;
    const scopeKey = target === "production" ? "production" : "preview";
    const scopeProjectId = install.neon[scopeKey]?.projectId;
    if (scopeProjectId && deps.listBranches) {
      branchNames = deps.listBranches(scopeProjectId);
    } else if (scopeProjectId && have("neonctl")) {
      try {
        branchNames = listNeonBranchNames(scopeProjectId, { orgId });
      } catch {
        branchNames = null;
      }
    }

    neonTarget = selectNeonTarget(install, {
      target,
      gitBranch,
      neonBranchNames: branchNames ?? undefined,
    });

    // If we assumed a preview branch that neonctl cannot resolve, fall back.
    if (
      neonTarget.strategy === "neon-preview-branch-assumed" &&
      !deps.connectionString &&
      have("neonctl")
    ) {
      try {
        fetchNeonConnectionString({
          projectId: neonTarget.projectId,
          branch: neonTarget.branch,
          orgId,
          databaseName,
          pooled: opts.pooled,
        });
      } catch {
        neonTarget = selectNeonTarget(install, {
          target,
          gitBranch: null,
          neonBranchNames: branchNames ?? undefined,
        });
      }
    }
  }

  const getCs =
    deps.connectionString ||
    ((args) =>
      fetchNeonConnectionString({
        ...args,
        orgId,
        databaseName,
        pooled: opts.pooled,
      }));

  let databaseUrl;
  try {
    databaseUrl = getCs({
      projectId: neonTarget.projectId,
      branch: neonTarget.branch,
    });
  } catch (err) {
    // Fall back to default branch of the same project when a preview clone is gone.
    if (neonTarget.strategy.startsWith("neon-preview-branch") && project) {
      const install = getInstallConfig(map, project);
      const fallback = selectNeonTarget(install, {
        target,
        gitBranch: null,
      });
      databaseUrl = getCs({
        projectId: fallback.projectId,
        branch: fallback.branch,
      });
      neonTarget = { ...fallback, strategy: `${fallback.strategy}+fallback-from-missing-preview` };
    } else {
      throw err;
    }
  }

  const host = extractDatabaseHostname(databaseUrl);
  const protectedHit = isProtectedDatabaseUrl(databaseUrl);

  return {
    databaseUrl,
    host,
    protected: protectedHit,
    deployment: deployment
      ? {
          id: deployment.id,
          name: deployment.name,
          url: deployment.url,
          target: deployment.target,
          readyState: deployment.readyState,
        }
      : null,
    vercelProject: project,
    gitBranch,
    target,
    neon: neonTarget,
    strategy:
      "neonctl-connection-string (avoids vercel env pull sensitive-var exclusion and CLI deploy branch-override gaps)",
    resolvedAt: new Date().toISOString(),
  };
}

/* --------------------------------------------------------------------- main */

function printHelp() {
  console.log(`Usage:
  node scripts/resolve-deployment-database-url.mjs <deployment-id-or-url>
  node scripts/resolve-deployment-database-url.mjs --project <vercel-project> [--branch <git-branch>] [--target production|preview]
  node scripts/resolve-deployment-database-url.mjs --neon-project-id <id> --neon-branch <name>

Options:
  --project, -p       Vercel project name (conference-os-ata, conference-os-vercel, …)
  --branch, -b        Git branch (for preview Neon clone lookup)
  --target            production | preview | development (default: from deployment, else preview)
  --scope, -S         Vercel team scope (default: ${DEFAULT_SCOPE})
  --host-only         Print only the hostname (never the password)
  --json              Machine-readable full report (includes databaseUrl)
  --export NAME       Print 'export NAME=…' for shell eval
  --unpooled          Request the direct (non-pooler) Neon URL
  --neon-project-id   Bypass the install map
  --neon-branch       Bypass the install map
  --allow-protected   Do not warn when the resolved host is a protected Production marker

Resolves credentials for the limitations documented in docs/runbooks/tenant-upgrade-pipeline.md §1:
  sensitive Production pull, sensitive Preview pull, CLI deploy with no branch env override.

See docs/runbooks/tenant-upgrade-pipeline.md (#1090 implements #462/#464).`);
}

export async function main(argv = process.argv.slice(2)) {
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
  if (!opts.ref && !opts.project && !(opts.neonProjectId && opts.neonBranch)) {
    printHelp();
    return 1;
  }
  if (!have("neonctl") && !(opts.neonProjectId && false)) {
    // neonctl required unless a future API-key path is added; check now.
    if (!have("neonctl")) {
      console.error(
        "✗ neonctl is required (and authenticated: neonctl auth). " +
          "vercel env pull cannot recover sensitive DATABASE_URL values.",
      );
      return 1;
    }
  }

  let result;
  try {
    result = resolveDeploymentDatabaseUrl(opts);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    return 1;
  }

  if (result.protected && !opts.allowProtected) {
    console.error(
      `⚠ Resolved host is a protected Production marker (${result.host}). ` +
        `Refusing to print the full URL unless --allow-protected is set. ` +
        `Host only: ${result.host}`,
    );
    if (opts.json) {
      const safe = { ...result, databaseUrl: null, redacted: true };
      console.log(JSON.stringify(safe, null, 2));
    } else if (opts.hostOnly || true) {
      console.log(result.host);
    }
    return 2;
  }

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (opts.hostOnly) {
    console.log(result.host ?? "");
    return 0;
  }
  if (opts.exportName) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(opts.exportName)) {
      console.error(`✗ Invalid export name: ${opts.exportName}`);
      return 1;
    }
    // Single-quote shell escape
    const escaped = result.databaseUrl.replace(/'/g, `'\\''`);
    console.log(`export ${opts.exportName}='${escaped}'`);
    return 0;
  }

  // Default: print the URL alone on stdout so operators can capture it.
  // Metadata goes to stderr so pipes stay clean.
  console.error(
    `✓ ${result.vercelProject ?? "?"} target=${result.target} neon=${result.neon.projectId}/${result.neon.branch} strategy=${result.neon.strategy}`,
  );
  console.error(`  host=${result.host}`);
  console.log(result.databaseUrl);
  return 0;
}

const isMain = isMainModule(import.meta.url);

if (isMain) {
  main().then((code) => process.exit(code ?? 0));
}
