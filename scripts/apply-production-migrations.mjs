#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Controlled production schema apply (#1290, redesign #1375).
 *
 * Production `prisma migrate deploy` no longer runs inside the Vercel build
 * (scripts/build.mjs). This script is the post-release apply path:
 *   .github/workflows/production-migrate.yml via explicit workflow_dispatch.
 *
 * Trust split (endorsed on #1380, implemented here — do not invert it):
 *   - This script, config/install-database-map.json, and target resolution
 *     come from the TRUSTED default-branch checkout.
 *   - The pinned ref contributes INERT DATA only: each migration.sql file.
 *   - `migration_lock.toml` is owned by the trusted checkout.
 *   - `prisma migrate deploy` reads schema.prisma only to locate the
 *     datasource; it does not diff models. Trusted schema over pinned
 *     migrations is therefore well defined.
 *
 * Safety chain (same gates as the historical build path, without blocking
 * the Next.js build):
 *   1. Resolve DATABASE_URL (env, or Neon API for the selected install)
 *   2. Refuse non-production hosts (skipped only after a rehearsal target
 *      has been proven to be a distinct Neon branch id in the same project)
 *   3. inspectCommittedMigrations — destructive SQL fail-closed
 *   4. ledger-rename preflight — old volunteer directory names only
 *      (the ephemeral rehearsal calls this same function, so the preflight stays)
 *   5. prisma migrate diff + inspectSchemaDiff — non-additive fail-closed
 *   6. prisma migrate deploy (with advisory-lock retries)
 *   7. DSAR index presence, validity and definition check, then zero-drift verification (against
 *      schema.prisma, or against the staged
 *      migrations directory when the pin is a strict prefix of trusted)
 *
 * Preview/dev still apply inside the Vercel build under migrate-deploy-policy
 * (#678). This script is production-only and must never be pointed at nonprod
 * except via the explicit, validated rehearsal-target path.
 */

import { resolveOperatorIdentifiers } from "./lib/operator-identifiers.mjs";
import { spawn } from "node:child_process";
import { prismaDatabaseUrl } from "./lib/maintenance-database-policy.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  inspectCommittedMigrations,
  inspectSchemaDiff,
  redactDatabaseCredentials,
  summarizeApprovedOperations,
} from "./schema-diff-guard.mjs";
import {
  isTransientMigrateAdvisoryLockFailure,
  MIGRATE_DEPLOY_RETRY_DELAYS_MS,
  retryTransientDatabaseOperation,
} from "./retry-transient-database.mjs";
import {
  matchesProtectedDatabaseHost,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts.mjs";
import { isMainModule } from "./lib/is-main.mjs";
import { verifyDsarIndexes } from "./dsar-index-validity.mjs";
import { connectAndApplyLedgerRenames } from "./migration-ledger-renames.mjs";
import { createFixedOriginClient } from "./neon-rehearsal-resources.mjs";
import {
  POLICY,
  assertStrictProducerContext,
  contextFromProcessEnv,
  ownedChildName,
  parseEphemeralRehearsalFlag,
  readTrustedInstallMap,
  resolveAdmissionPath,
  resolveReceiptDir,
  runEphemeralLifecycle,
} from "./production-rehearsal-guard.mjs";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const prismaExecutable = path.join(
  repositoryRoot,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "prisma.cmd" : "prisma"
);
const DEFAULT_INSTALL_MAP = path.join(
  repositoryRoot,
  "config",
  "install-database-map.json"
);
const DEFAULT_WORKFLOW_PATH = path.join(
  repositoryRoot,
  ".github",
  "workflows",
  "production-migrate.yml"
);
const NEON_API = "https://console.neon.tech/api/v2";
const NEON_API_TIMEOUT_MS = 15_000;
const SAFE_TOKEN = /^[A-Za-z0-9._/-]{1,200}$/;

/**
 * Canonical install key in config/install-database-map.json. Callers must
 * name the install explicitly — this is not a missing-input default
 * (#1405 round-3 residual E).
 */
export const DEFAULT_INSTALL = "conference-os-vercel";

/**
 * Env var naming the install to migrate. Each install in
 * config/install-database-map.json owns a distinct production Neon project
 * and a distinct pinned git branch.
 */
export const INSTALL_ENV_VAR = "PRODUCTION_MIGRATE_INSTALL";

/**
 * Optional Neon branch name in the install's production project. When set,
 * the apply targets that branch instead of neon.production. Refused unless
 * it resolves to a branch id distinct from the configured production branch.
 */
export const REHEARSAL_ENV_VAR = "PRODUCTION_MIGRATE_REHEARSAL_TARGET";

/** Drift-check destination. Default matches the #1290 script byte-for-byte. */
export const DRIFT_TARGET_ENV_VAR = "PRODUCTION_MIGRATE_DRIFT_TARGET";

export const PINNED_PREFIX_DIVERGED_MESSAGE =
  "Pinned migration list is not an ordered prefix of the trusted branch";
export const PINNED_SQL_MISMATCH_MESSAGE =
  "Pinned migration.sql is not byte-identical to the trusted copy";
export const REHEARSAL_NOT_DISTINCT_MESSAGE =
  "Rehearsal target resolved to the install production branch id";
export const REHEARSAL_DATABASE_URL_REFUSED_MESSAGE =
  "Refusing DATABASE_URL override while a rehearsal target is set";
export const NONCANONICAL_DATABASE_URL_REFUSED_MESSAGE =
  "Refusing DATABASE_URL override for a non-canonical install";
export const PRESET_DATABASE_URL_REFUSED_MESSAGE =
  "Refusing DATABASE_URL override that does not match the mapped Neon target";
export const INSTALL_CHOICE_MISMATCH_MESSAGE =
  "production-migrate install choice list does not match config/install-database-map.json keys";
export const INSTALL_NOT_CHOICE_MESSAGE =
  "production-migrate workflow install input must be type: choice";
export const UNKNOWN_CLI_ARGUMENT_MESSAGE =
  "Unknown apply-production-migrations argument";
export const WORKFLOW_INSTALL_REQUIRED_MESSAGE =
  "Missing or blank PRODUCTION_MIGRATE_INSTALL; refusing to default to conference-os-vercel";
export const INSTALL_HOST_MISMATCH_MESSAGE =
  "Refusing production migrate apply: resolved host is not the named install's mapped host";
export const MISSING_EXPECTED_HOST_MESSAGE =
  "Refusing production migrate apply without the named install's mapped host; membership in the protected set is not identity";
export const SHADOW_DATABASE_ENV_VAR = "SHADOW_DATABASE_URL";
export const MISSING_SHADOW_DATABASE_URL_MESSAGE =
  "Refusing the --to-migrations pre-apply check: SHADOW_DATABASE_URL is missing. Prisma would create and drop a shadow database using the production branch credentials. Set SHADOW_DATABASE_URL to a dedicated shadow database URL.";
export const SHADOW_DATABASE_SAME_AS_TARGET_MESSAGE =
  "Refusing SHADOW_DATABASE_URL: host and database match the apply target. The shadow must be a distinct database.";
export const SHADOW_DATABASE_PROTECTED_HOST_MESSAGE =
  "Refusing SHADOW_DATABASE_URL: host matches a protected production database. Prisma would run untested DDL against production.";
export const SHADOW_DATABASE_TARGET_REQUIRED_MESSAGE =
  "Refusing the --to-migrations pre-apply check: apply target DATABASE_URL is required to prove the shadow is distinct.";

async function fetchWithTimeout(fetchImpl, input, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NEON_API_TIMEOUT_MS);
  try {
    return await fetchImpl(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} databaseUrl
 */
function run(command, args, databaseUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl,
        ...(process.env.SHADOW_DATABASE_URL ? { SHADOW_DATABASE_URL: prismaDatabaseUrl(process.env.SHADOW_DATABASE_URL) } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const result = {
        code: code ?? 1,
        stdout: redactDatabaseCredentials(stdout, databaseUrl),
        stderr: redactDatabaseCredentials(stderr, databaseUrl),
      };
      if (result.code === 0) {
        resolve(result);
      } else {
        const error = new Error(
          `Command failed with exit code ${result.code}: ${path.basename(command)}`
        );
        error.result = result;
        reject(error);
      }
    });
  });
}

function printCommandOutput(result) {
  if (result?.stdout?.trim()) process.stdout.write(result.stdout);
  if (result?.stderr?.trim()) process.stderr.write(result.stderr);
}

function describeTransientRetry(error) {
  if (isTransientMigrateAdvisoryLockFailure(error)) {
    return "migrate advisory lock busy (P1002)";
  }
  return "database connection unavailable";
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveInstallName(env = process.env) {
  const raw = env[INSTALL_ENV_VAR];
  if (raw == null || !String(raw).trim()) {
    throw new Error(WORKFLOW_INSTALL_REQUIRED_MESSAGE);
  }
  return String(raw).trim();
}

/**
 * True when this process is a GitHub Actions job. Used to ignore ambient
 * DATABASE_URL and always resolve from the trusted map (#1405 residual B).
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {boolean}
 */
export function isWorkflowContext(env = process.env) {
  return String(env.GITHUB_ACTIONS ?? "").trim().toLowerCase() === "true";
}

/**
 * The caller must name the install in every context. A missing/blank
 * value used to fall through to DEFAULT_INSTALL and apply the canonical
 * database, including outside GitHub Actions (#1405 round-3 residual E).
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 */
export function assertInstallInWorkflowContext(env = process.env) {
  resolveInstallName(env);
}

/**
 * Parse hostname and database name from a Postgres URL. Never returns
 * userinfo or query. Database is the first path segment.
 *
 * @param {string} databaseUrl
 * @param {string} label
 * @returns {{ host: string, database: string }}
 */
function postgresUrlHostAndDatabase(databaseUrl, label) {
  let parsed;
  try {
    parsed = new URL(String(databaseUrl));
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }
  const host = parsed.hostname;
  if (!host) {
    throw new Error(`${label} is not a valid URL.`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""))
    .split("/")[0]
    .split("?")[0];
  return { host, database };
}

/**
 * `prisma migrate diff --to-migrations` applies committed SQL to a
 * shadow database. Without an explicit shadow URL Prisma/Neon creates
 * that shadow using the production-branch credentials. Refuse rather
 * than run untested DDL inside the production branch.
 *
 * Presence is not enough (#1405 round-3 residual C): the shadow's
 * host+database must differ from the apply target, and the shadow host
 * must not be in the protected production set.
 *
 * This guard runs before `prisma migrate diff` / `migrate deploy`. It
 * does not wrap `prisma generate`, which is DB-less codegen and does
 * not open a database connection.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @param {string} [targetDatabaseUrl]
 * @returns {string}
 */
export function assertShadowDatabaseConfigured(
  env = process.env,
  targetDatabaseUrl
) {
  const raw = env[SHADOW_DATABASE_ENV_VAR];
  if (raw == null || !String(raw).trim()) {
    throw new Error(MISSING_SHADOW_DATABASE_URL_MESSAGE);
  }
  const shadowUrl = String(raw).trim();
  if (targetDatabaseUrl == null || !String(targetDatabaseUrl).trim()) {
    throw new Error(SHADOW_DATABASE_TARGET_REQUIRED_MESSAGE);
  }

  const shadow = postgresUrlHostAndDatabase(shadowUrl, SHADOW_DATABASE_ENV_VAR);
  const target = postgresUrlHostAndDatabase(
    String(targetDatabaseUrl),
    "DATABASE_URL"
  );
  const shadowFingerprint = neonEndpointFingerprint(shadowUrl);
  const targetFingerprint = neonEndpointFingerprint(String(targetDatabaseUrl));
  if (
    shadowFingerprint.toLowerCase() === targetFingerprint.toLowerCase() &&
    shadow.database.toLowerCase() === target.database.toLowerCase()
  ) {
    throw new Error(SHADOW_DATABASE_SAME_AS_TARGET_MESSAGE);
  }

  const hosts = resolveProtectedDatabaseHosts(env);
  if (matchesProtectedDatabaseHost(shadow.host, hosts)) {
    throw new Error(SHADOW_DATABASE_PROTECTED_HOST_MESSAGE);
  }

  return shadowUrl;
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {string} empty string when the rehearsal input is absent
 */
export function resolveRehearsalTarget(env = process.env) {
  const raw = env[REHEARSAL_ENV_VAR];
  return raw != null && String(raw).trim() ? String(raw).trim() : "";
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {"schema" | "migrations"}
 */
export function resolveDriftTarget(env = process.env) {
  const raw = env[DRIFT_TARGET_ENV_VAR];
  const value = raw != null && String(raw).trim() ? String(raw).trim() : "schema";
  if (value !== "schema" && value !== "migrations") {
    throw new Error(
      `Unknown ${DRIFT_TARGET_ENV_VAR} "${value}". Expected "schema" or "migrations".`
    );
  }
  return value;
}

/**
 * @param {string} name
 * @param {unknown} value
 * @returns {string}
 */
export function assertSafeToken(name, value) {
  const text = String(value ?? "");
  if (!SAFE_TOKEN.test(text)) {
    throw new Error(
      `Refusing unsafe value for ${name}: ${JSON.stringify(text)}`
    );
  }
  return text;
}

/**
 * Load one install's production Neon project/branch from the trusted map.
 *
 * @param {string} [install]
 * @param {string} [mapPath]
 * @param {{ readFileSync: Function }} [fsModule]
 */
export function loadInstallProductionNeonTarget(
  install = DEFAULT_INSTALL,
  mapPath = DEFAULT_INSTALL_MAP,
  fsModule = fs
) {
  const raw = fsModule.readFileSync(mapPath, "utf8");
  const parsed = resolveOperatorIdentifiers(JSON.parse(raw));
  const entry = parsed?.installs?.[install];
  if (!entry) {
    const known = Object.keys(parsed?.installs ?? {}).join(", ") || "(none)";
    throw new Error(
      `Unknown install "${install}". config/install-database-map.json defines: ${known}.`
    );
  }
  const prod = entry?.neon?.production;
  if (!prod?.projectId || !prod?.branch) {
    throw new Error(
      `config/install-database-map.json missing ${install}.neon.production projectId/branch`
    );
  }
  const endpointFingerprint = String(prod.endpointFingerprint ?? "").trim();
  if (!endpointFingerprint) {
    throw new Error(
      `config/install-database-map.json missing ${install}.neon.production.endpointFingerprint`
    );
  }
  return {
    install,
    pinBranch: entry.pinBranch ? String(entry.pinBranch) : null,
    controlledApplyBranch: entry.controlledApplyBranch
      ? String(entry.controlledApplyBranch)
      : null,
    projectId: String(prod.projectId),
    branch: String(prod.branch),
    databaseName: String(parsed.defaultDatabaseName || "neondb"),
    endpointFingerprint,
  };
}

/**
 * Every install needs an explicit branch that governs its production
 * migration payload. This is deliberately separate from pinBranch: demo is
 * deployed from selected release commits without participating in the
 * customer pin-promotion flow, but its migrations still come from release.
 *
 * @param {{ install: string, controlledApplyBranch: string | null }} target
 */
export function assertInstallHasControlledApplyPath(target) {
  if (!target?.controlledApplyBranch) {
    throw new Error(
      `Install "${target?.install}" has no controlledApplyBranch in config/install-database-map.json; ` +
        "it has no controlled production apply path and must not be migrated by this script."
    );
  }
  return target;
}

/**
 * Load the canonical production Neon project/branch for conference-os-vercel.
 *
 * Return shape is deliberately the original three fields so existing callers
 * and their tests stay byte-identical. New code should call
 * loadInstallProductionNeonTarget.
 *
 * @param {string} [mapPath]
 * @param {{ readFileSync: Function }} [fsModule]
 */
export function loadCanonicalProductionNeonTarget(
  mapPath = DEFAULT_INSTALL_MAP,
  fsModule = fs
) {
  const target = loadInstallProductionNeonTarget(
    DEFAULT_INSTALL,
    mapPath,
    fsModule
  );
  return {
    projectId: target.projectId,
    branch: target.branch,
    databaseName: target.databaseName,
  };
}

/**
 * Migration directories Prisma would apply, in apply order (lexicographic
 * folder name). `migration_lock.toml` is a file, not a migration, and is
 * never part of this list.
 *
 * @param {string} migrationsDir
 * @param {{ readdirSync: Function, readFileSync: Function }} [fsModule]
 * @returns {string[]}
 */
export function listMigrationDirectoryNames(migrationsDir, fsModule = fs) {
  let entries;
  try {
    entries = fsModule.readdirSync(migrationsDir, { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `Cannot read migrations directory ${migrationsDir}: ${
        error instanceof Error ? error.message : error
      }`
    );
  }
  const names = [];
  for (const entry of entries) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || name === "migration_lock.toml") continue;
    const isDirectory =
      typeof entry === "string"
        ? true
        : typeof entry?.isDirectory === "function"
          ? entry.isDirectory()
          : false;
    if (!isDirectory) continue;
    try {
      fsModule.readFileSync(path.join(migrationsDir, name, "migration.sql"));
    } catch {
      continue;
    }
    names.push(String(name));
  }
  names.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return names;
}

/**
 * Load-bearing prefix check. `prisma migrate deploy` checksums only
 * migrations already recorded in `_prisma_migrations`. A pinned history
 * that is not an ancestor-consistent prefix of the trusted branch can
 * introduce divergent, unchecked SQL. This must run in the trusted
 * position before any apply.
 *
 * @param {string} pinnedMigrationsDir
 * @param {string} trustedMigrationsDir
 * @param {{ readdirSync: Function, readFileSync: Function }} [fsModule]
 */
export function assertPinnedMigrationsAreTrustedPrefix(
  pinnedMigrationsDir,
  trustedMigrationsDir,
  fsModule = fs
) {
  const pinned = listMigrationDirectoryNames(pinnedMigrationsDir, fsModule);
  const trusted = listMigrationDirectoryNames(trustedMigrationsDir, fsModule);

  for (let index = 0; index < pinned.length; index += 1) {
    if (index >= trusted.length || pinned[index] !== trusted[index]) {
      throw new Error(
        `${PINNED_PREFIX_DIVERGED_MESSAGE}: at index ${index} ` +
          `pinned=${JSON.stringify(pinned[index] ?? "<end>")} ` +
          `trusted=${JSON.stringify(trusted[index] ?? "<end>")}.`
      );
    }
    const pinnedBytes = Buffer.from(
      fsModule.readFileSync(
        path.join(pinnedMigrationsDir, pinned[index], "migration.sql")
      )
    );
    const trustedBytes = Buffer.from(
      fsModule.readFileSync(
        path.join(trustedMigrationsDir, trusted[index], "migration.sql")
      )
    );
    if (!pinnedBytes.equals(trustedBytes)) {
      throw new Error(`${PINNED_SQL_MISMATCH_MESSAGE}: ${pinned[index]}.`);
    }
  }

  return {
    pinned,
    trusted,
    strictPrefix: pinned.length < trusted.length,
  };
}

/**
 * Copy only each pinned migration.sql into the trusted
 * workspace migrations directory.
 *
 * migration_lock.toml is owned by the TRUSTED checkout. A naive
 * `cp -R pinned/prisma/migrations/. prisma/migrations/` would overwrite
 * the trusted lock file with the pinned one. We never copy the pinned
 * lock file; we keep (or restore) the trusted one and replace only SQL.
 *
 * Extra trusted-only migration directories are removed so `migrate deploy`
 * cannot apply migrations that exist only on the trusted branch.
 *
 * @param {{
 *   pinnedMigrationsDir: string,
 *   workspaceMigrationsDir: string,
 *   fsModule?: typeof fs,
 * }} input
 */
export function stagePinnedMigrationSql(input) {
  const fsModule = input.fsModule ?? fs;
  const pinnedDir = input.pinnedMigrationsDir;
  const workspaceDir = input.workspaceMigrationsDir;
  const lockName = "migration_lock.toml";
  const lockPath = path.join(workspaceDir, lockName);

  // Take migration_lock.toml from the TRUSTED checkout and copy only
  // each pinned <migration-dir>/migration.sql. The pinned lock file is
  // inert data we deliberately do not own here.
  let trustedLock = null;
  try {
    trustedLock = fsModule.readFileSync(lockPath);
  } catch {
    trustedLock = null;
  }

  const existing = fsModule.readdirSync(workspaceDir, { withFileTypes: true });
  for (const entry of existing) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || name === lockName) continue;
    const entryPath = path.join(workspaceDir, name);
    const isDirectory =
      typeof entry === "string"
        ? true
        : typeof entry?.isDirectory === "function"
          ? entry.isDirectory()
          : false;
    if (isDirectory) {
      fsModule.rmSync(entryPath, { recursive: true, force: true });
    }
  }

  const pinnedNames = listMigrationDirectoryNames(pinnedDir, fsModule);
  for (const name of pinnedNames) {
    const sql = fsModule.readFileSync(
      path.join(pinnedDir, name, "migration.sql")
    );
    const destDir = path.join(workspaceDir, name);
    fsModule.mkdirSync(destDir, { recursive: true });
    fsModule.writeFileSync(path.join(destDir, "migration.sql"), sql);
  }

  if (trustedLock != null) {
    fsModule.writeFileSync(lockPath, trustedLock);
  }

  return { copied: pinnedNames, preservedLock: trustedLock != null };
}

/**
 * Extract `on.workflow_dispatch.inputs.install` from the workflow YAML
 * without a YAML library (js-yaml is an override, not a direct dependency).
 *
 * @param {string} workflowSource
 * @returns {{ type: string | null, options: string[] }}
 */
export function readWorkflowInstallChoiceOptions(workflowSource) {
  const lines = String(workflowSource).split(/\n/);
  let seenOn = false;
  let seenDispatch = false;
  let seenInputs = false;
  let inInstall = false;
  let inOptions = false;
  let installIndent = null;
  let optionsIndent = null;
  let type = null;
  const options = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    if (/^\s*#/.test(line) || line.trim() === "") continue;
    const indent = line.match(/^ */)[0].length;
    const trimmed = line.trim();

    if (!seenOn) {
      if (/^on:\s*$/.test(line) || /^on:\s+\S/.test(line)) {
        seenOn = true;
        if (trimmed.includes("workflow_dispatch")) seenDispatch = true;
      }
      continue;
    }

    if (!seenDispatch) {
      if (indent === 0 && /:$/.test(trimmed) && !trimmed.startsWith("on:")) {
        break;
      }
      if (/^workflow_dispatch:\s*$/.test(trimmed)) {
        seenDispatch = true;
      }
      continue;
    }

    if (!seenInputs) {
      if (indent === 0) break;
      if (/^inputs:\s*$/.test(trimmed)) {
        seenInputs = true;
      }
      continue;
    }

    if (!inInstall) {
      if (indent === 0) break;
      if (/^install:\s*$/.test(trimmed)) {
        inInstall = true;
        installIndent = indent;
      }
      continue;
    }

    if (!inOptions && indent <= installIndent) {
      break;
    }

    if (!inOptions) {
      const typeMatch = trimmed.match(/^type:\s*(\S+)\s*$/);
      if (typeMatch) type = typeMatch[1];
      if (/^options:\s*$/.test(trimmed)) {
        inOptions = true;
        optionsIndent = indent;
      }
      continue;
    }

    if (indent <= optionsIndent) break;
    const item = trimmed.match(/^- \s*(.+?)\s*$/);
    if (!item) break;
    options.push(item[1]);
  }

  if (!inInstall) {
    throw new Error(
      "production-migrate workflow is missing workflow_dispatch.inputs.install"
    );
  }
  return { type, options };
}

/**
 * The workflow `type: choice` list and the trusted map key set must be
 * identical. A choice list that silently disagrees with the map reintroduces
 * a targeting surprise by another route.
 *
 * @param {string} workflowSource
 * @param {string} mapSource
 */
export function assertWorkflowInstallChoicesMatchMap(
  workflowSource,
  mapSource
) {
  const parsed = readWorkflowInstallChoiceOptions(workflowSource);
  if (parsed.type !== "choice") {
    throw new Error(
      `${INSTALL_NOT_CHOICE_MESSAGE} (found ${JSON.stringify(parsed.type)}).`
    );
  }
  const map = JSON.parse(mapSource);
  const mapKeys = Object.keys(map?.installs ?? {}).sort();
  const choices = [...parsed.options].sort();
  if (
    mapKeys.length !== choices.length ||
    mapKeys.some((key, index) => key !== choices[index])
  ) {
    throw new Error(
      `${INSTALL_CHOICE_MISMATCH_MESSAGE}. ` +
        `workflow=[${choices.join(", ")}] map=[${mapKeys.join(", ")}]`
    );
  }
  return { choices, mapKeys };
}

/**
 * @param {string} [workflowPath]
 * @param {string} [mapPath]
 * @param {{ readFileSync: Function }} [fsModule]
 */
export function assertCommittedWorkflowInstallChoices(
  workflowPath = DEFAULT_WORKFLOW_PATH,
  mapPath = DEFAULT_INSTALL_MAP,
  fsModule = fs
) {
  return assertWorkflowInstallChoicesMatchMap(
    fsModule.readFileSync(workflowPath, "utf8"),
    fsModule.readFileSync(mapPath, "utf8")
  );
}

/**
 * Neon endpoint identity from a host, host fingerprint, or connection URL:
 * the first DNS label with a trailing `-pooler` suffix stripped. Never
 * returns userinfo, path, query, or anything after the hostname.
 *
 * @param {string} hostOrUrl
 * @returns {string}
 */
export function neonEndpointFingerprint(hostOrUrl) {
  const raw = String(hostOrUrl ?? "").trim();
  if (!raw) {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  if (/:\/\//.test(raw)) {
    return databaseUrlHostFingerprint(raw);
  }
  const host = raw.split("/")[0] ?? raw;
  if (!host) {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  const head = host.split(".")[0] ?? host;
  return head.replace(/-pooler$/i, "");
}

/**
 * @param {string} databaseUrl
 * @param {{ expectedHost?: string }} [options]
 */
export function assertProductionDatabaseUrl(databaseUrl, options = {}) {
  if (!databaseUrl || typeof databaseUrl !== "string") {
    throw new Error("DATABASE_URL is required for production migration apply.");
  }
  let host;
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  const expectedRaw = options.expectedHost;
  if (expectedRaw == null || !String(expectedRaw).trim()) {
    throw new Error(MISSING_EXPECTED_HOST_MESSAGE);
  }
  const expected = neonEndpointFingerprint(String(expectedRaw).trim());
  const actual = neonEndpointFingerprint(databaseUrl);
  if (expected.toLowerCase() !== actual.toLowerCase()) {
    throw new Error(
      `${INSTALL_HOST_MISMATCH_MESSAGE}. ` +
        `EXPECTED host ${expected} ACTUAL host ${actual}.`
    );
  }
  return host;
}

/**
 * @param {string} databaseUrl
 * @returns {string} hostname
 */
export function assertRehearsalDatabaseUrl(databaseUrl) {
  if (!databaseUrl || typeof databaseUrl !== "string") {
    throw new Error("DATABASE_URL is required for rehearsal migration apply.");
  }
  let host;
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  if (!host.toLowerCase().includes("neon.tech")) {
    throw new Error(
      `Refusing rehearsal apply against non-Neon host "${host}".`
    );
  }
  return host;
}

/**
 * Stable Neon endpoint identity from a connection URL: the first DNS label
 * with a trailing `-pooler` suffix stripped. Never returns userinfo, path,
 * query, or anything after the hostname.
 *
 * @param {string} databaseUrl
 * @returns {string}
 */
export function databaseUrlHostFingerprint(databaseUrl) {
  if (!databaseUrl || typeof databaseUrl !== "string") {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  let host;
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  if (!host) {
    throw new Error("DATABASE_URL is not a valid URL.");
  }
  const head = host.split(".")[0] ?? host;
  return head.replace(/-pooler$/i, "");
}

/**
 * A preset DATABASE_URL may be used only after it resolves to the same Neon
 * endpoint as the trusted-map lookup. Compare host fingerprints, never the
 * full URL string (credentials and query differ across pooler/direct URIs).
 *
 * @param {string} presetUrl
 * @param {string} mappedUrl
 */
export function assertPresetDatabaseUrlMatchesMappedTarget(presetUrl, mappedUrl) {
  const expected = databaseUrlHostFingerprint(mappedUrl);
  const actual = databaseUrlHostFingerprint(presetUrl);
  if (expected.toLowerCase() !== actual.toLowerCase()) {
    throw new Error(
      `${PRESET_DATABASE_URL_REFUSED_MESSAGE}. ` +
        `EXPECTED host ${expected} ACTUAL host ${actual}.`
    );
  }
  return { expected, actual };
}

/**
 * Fetch a direct (non-pooler) connection URI for a Neon branch.
 *
 * @param {{
 *   apiKey: string,
 *   projectId: string,
 *   branchId: string,
 *   databaseName: string,
 *   fetchImpl: typeof fetch,
 * }} input
 * @returns {Promise<string>}
 */
async function fetchNeonConnectionUri(input) {
  const roleName = process.env.NEON_ROLE_NAME || "neondb_owner";
  const uriUrl = new URL(
    `${NEON_API}/projects/${encodeURIComponent(input.projectId)}/connection_uri`
  );
  uriUrl.searchParams.set("branch_id", input.branchId);
  uriUrl.searchParams.set("database_name", input.databaseName);
  uriUrl.searchParams.set("role_name", roleName);
  // Direct endpoint preferred for migrate deploy (matches rehearsal workflow).
  uriUrl.searchParams.set("pooled", "false");

  const uriResponse = await fetchWithTimeout(input.fetchImpl, uriUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${input.apiKey}`,
    },
  });
  if (!uriResponse.ok) {
    throw new Error(
      `Neon connection_uri failed HTTP ${uriResponse.status} for branch ${input.branchId}`
    );
  }
  const uriBody = await uriResponse.json();
  const uri = uriBody?.uri;
  if (!uri || typeof uri !== "string") {
    throw new Error("Neon connection_uri response missing uri");
  }
  return uri;
}

/**
 * @param {{
 *   apiKey: string,
 *   projectId: string,
 *   fetchImpl: typeof fetch,
 * }} input
 */
/** Stop after this many pages. A cursor that never ends must not loop. */
const MAX_NEON_BRANCH_LIST_PAGES = 50;

/**
 * Follow `pagination.next` as the `cursor` query until it is missing or
 * `""`. A missing pagination object is the one-page envelope. A non-string
 * `next` and a repeated cursor are malformed. This does not validate
 * branch ids; callers still match by name.
 *
 * @param {{
 *   apiKey: string,
 *   projectId: string,
 *   fetchImpl: typeof fetch,
 * }} input
 */
async function listNeonBranches(input) {
  /** @type {unknown[]} */
  const branches = [];
  const seenCursors = new Set();
  /** @type {string | undefined} */
  let cursor;
  for (let page = 0; page < MAX_NEON_BRANCH_LIST_PAGES; page += 1) {
    const url = new URL(
      `${NEON_API}/projects/${encodeURIComponent(input.projectId)}/branches`,
    );
    if (cursor !== undefined) url.searchParams.set("cursor", cursor);
    const branchesResponse = await fetchWithTimeout(input.fetchImpl, url, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
    });
    if (!branchesResponse.ok) {
      throw new Error(
        `Neon list branches failed HTTP ${branchesResponse.status} for project ${input.projectId}`
      );
    }
    const branchesBody = await branchesResponse.json();
    const pageBranches = branchesBody?.branches;
    if (!Array.isArray(pageBranches)) {
      throw new Error(
        `Neon list branches response malformed for project ${input.projectId}`
      );
    }
    branches.push(...pageBranches);
    const pagination = branchesBody?.pagination;
    if (pagination == null) return branches;
    if (typeof pagination !== "object" || Array.isArray(pagination)) {
      throw new Error(
        `Neon list branches pagination malformed for project ${input.projectId}`
      );
    }
    const next = /** @type {{ next?: unknown }} */ (pagination).next;
    if (next == null || next === "") return branches;
    if (typeof next !== "string") {
      throw new Error(
        `Neon list branches pagination malformed for project ${input.projectId}`
      );
    }
    if (seenCursors.has(next)) {
      throw new Error(
        `Neon list branches pagination cursor repeated for project ${input.projectId}`
      );
    }
    seenCursors.add(next);
    cursor = next;
  }
  throw new Error(
    `Neon list branches pagination exhausted the page cap for project ${input.projectId}`
  );
}

/**
 * Fetch a direct (non-pooler) connection URI for the production Neon branch.
 *
 * In GitHub Actions the URL is ALWAYS the trusted-map Neon URI for the
 * named install. Ambient DATABASE_URL is ignored so a canonical secret
 * mispointed at ATA cannot apply to ATA (#1405 round-3 residual B).
 *
 * Outside Actions, DATABASE_URL may still be used for the canonical
 * install with no rehearsal target, and only after its host fingerprint
 * matches the trusted-map Neon target for that install. A secret name is
 * not proof of database identity.
 *
 * When rehearsalTarget is absent, the Neon fetch sequence for the named
 * install is the same as #1290: list branches, pick neon.production.branch,
 * request connection_uri for that branch id.
 *
 * @param {{
 *   apiKey?: string,
 *   mapPath?: string,
 *   fetchImpl?: typeof fetch,
 *   fsModule?: { readFileSync: Function },
 *   install?: string,
 *   rehearsalTarget?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 * }} [options]
 * @returns {Promise<string>}
 */
export async function resolveProductionDatabaseUrl(options = {}) {
  const env = options.env ?? process.env;
  const install = options.install ?? resolveInstallName(env);
  const rehearsalTarget =
    options.rehearsalTarget === undefined
      ? resolveRehearsalTarget(env)
      : String(options.rehearsalTarget ?? "").trim();

  const inWorkflow = isWorkflowContext(env);
  const presetUrl = inWorkflow ? "" : env.DATABASE_URL?.trim() || "";

  if (rehearsalTarget) {
    assertSafeToken("rehearsal_target", rehearsalTarget);
    if (presetUrl) {
      throw new Error(
        `${REHEARSAL_DATABASE_URL_REFUSED_MESSAGE}. ` +
          "The rehearsal URI must come from the Neon API in the trusted position."
      );
    }
  } else if (presetUrl) {
    if (install !== DEFAULT_INSTALL) {
      throw new Error(
        `${NONCANONICAL_DATABASE_URL_REFUSED_MESSAGE} "${install}". ` +
          "PRODUCTION_DATABASE_URL names the canonical database only."
      );
    }
    // Canonical preset: fall through and prove it against the trusted map
    // before it is used. Do not return the secret here.
  }

  const apiKey = options.apiKey ?? env.NEON_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Production migrate apply needs DATABASE_URL or NEON_API_KEY to resolve the canonical production connection string."
    );
  }

  const target = loadInstallProductionNeonTarget(
    install,
    options.mapPath ?? DEFAULT_INSTALL_MAP,
    options.fsModule ?? fs
  );
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is not available to call the Neon API.");
  }

  const branches = await listNeonBranches({
    apiKey,
    projectId: target.projectId,
    fetchImpl,
  });
  const productionBranch = branches.find(
    (entry) => entry?.name === target.branch
  );
  if (!productionBranch?.id) {
    throw new Error(
      `Neon project ${target.projectId} has no branch named "${target.branch}"`
    );
  }

  let branch = productionBranch;
  if (rehearsalTarget) {
    if (rehearsalTarget === target.branch) {
      throw new Error(
        `${REHEARSAL_NOT_DISTINCT_MESSAGE}: "${rehearsalTarget}" is the install's configured production branch.`
      );
    }
    const rehearsalBranch = branches.find(
      (entry) => entry?.name === rehearsalTarget
    );
    if (!rehearsalBranch?.id) {
      throw new Error(
        `Neon project ${target.projectId} has no rehearsal branch named "${rehearsalTarget}"`
      );
    }
    if (String(rehearsalBranch.id) === String(productionBranch.id)) {
      throw new Error(
        `${REHEARSAL_NOT_DISTINCT_MESSAGE}: "${rehearsalTarget}" is id ${rehearsalBranch.id}, ` +
          `same as production branch "${target.branch}".`
      );
    }
    branch = rehearsalBranch;
  }

  const mappedUri = await fetchNeonConnectionUri({
    apiKey,
    projectId: target.projectId,
    branchId: branch.id,
    databaseName: target.databaseName,
    fetchImpl,
  });

  if (presetUrl && !rehearsalTarget) {
    assertPresetDatabaseUrlMatchesMappedTarget(presetUrl, mappedUri);
    return presetUrl;
  }

  return mappedUri;
}

/**
 * @param {"schema" | "migrations"} driftTarget
 * @returns {string[]}
 */
export function migrateDiffArgs(driftTarget = "schema") {
  if (driftTarget === "migrations") {
    return [
      "migrate",
      "diff",
      "--from-config-datasource",
      "--to-migrations",
      "prisma/migrations",
      "--script",
    ];
  }
  return [
    "migrate",
    "diff",
    "--from-config-datasource",
    "--to-schema",
    "prisma/schema.prisma",
    "--script",
  ];
}

async function readSchemaDiff(
  databaseUrl,
  runCommand = run,
  driftTarget = "schema"
) {
  return retryTransientDatabaseOperation(
    () => runCommand(prismaExecutable, migrateDiffArgs(driftTarget), databaseUrl),
    {
      onRetry: ({ nextAttempt, maxAttempts, delayMs, error }) => {
        console.warn(
          `[schema] ${describeTransientRetry(error)}; retrying drift check in ${delayMs / 1_000}s (attempt ${nextAttempt}/${maxAttempts}).`
        );
      },
    }
  );
}

/**
 * Core apply sequence — exported for unit tests with injected runners.
 *
 * @param {{
 *   databaseUrl: string,
 *   runCommand?: typeof run,
 *   readDiff?: typeof readSchemaDiff,
 *   fsModule?: typeof fs,
 *   repositoryRoot?: string,
 *   install?: string,
 *   expectedHost?: string,
 *   mapPath?: string,
 *   mapFs?: { readFileSync: Function },
 *   allowNonProductionHost?: boolean,
 *   driftTarget?: "schema" | "migrations",
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   verifyIndexes?: typeof verifyDsarIndexes,
 *   renameLedger?: (databaseUrl: string) => Promise<unknown>,
 * }} input
 */
export async function applyProductionMigrations(input) {
  const databaseUrl = input.databaseUrl;
  const prismaUrl = prismaDatabaseUrl(databaseUrl);
  const runCommand = input.runCommand ?? run;
  const driftTarget = input.driftTarget ?? "schema";
  if (driftTarget !== "schema" && driftTarget !== "migrations") {
    throw new Error(
      `Unknown drift target "${driftTarget}". Expected "schema" or "migrations".`
    );
  }
  // --to-migrations applies SQL onto a shadow database. Require the
  // dedicated URL (distinct from the target, not a protected host) before
  // prisma migrate diff / migrate deploy. `prisma generate` is DB-less
  // codegen and does not need this guard.
  if (driftTarget === "migrations") {
    prismaDatabaseUrl(assertShadowDatabaseConfigured(input.env ?? process.env, databaseUrl));
  }
  const readDiff =
    input.readDiff ??
    (() => readSchemaDiff(prismaUrl, runCommand, driftTarget));
  const fsModule = input.fsModule ?? fs;
  const root = input.repositoryRoot ?? repositoryRoot;

  const namedInstall =
    input.install != null && String(input.install).trim()
      ? String(input.install).trim()
      : "";
  // Named install: expected host is the map's recorded fingerprint, not a
  // caller-supplied value and not the resolved URL's own host.
  const expectedHost = namedInstall
    ? loadInstallProductionNeonTarget(
        namedInstall,
        input.mapPath,
        input.mapFs
      ).endpointFingerprint
    : input.expectedHost;

  const host = input.allowNonProductionHost
    ? assertRehearsalDatabaseUrl(databaseUrl)
    : assertProductionDatabaseUrl(databaseUrl, {
        expectedHost,
      });
  const installLabel = namedInstall || "(unspecified)";
  console.log(
    `[schema] Production migrate apply for install "${installLabel}" ` +
      `targeting host ${host} (#1290).`
  );

  const migrationsDir = path.join(root, "prisma", "migrations");
  const migrationInspection = inspectCommittedMigrations(
    migrationsDir,
    fsModule
  );
  if (!migrationInspection.safe) {
    const preview = migrationInspection.rejected
      .slice(0, 8)
      .map(
        (item) =>
          `${item.migration}: ${item.reason} — ${item.statement.trim().replace(/\s+/g, " ").slice(0, 120)}`
      )
      .join("\n- ");
    throw new Error(
      `[schema] Refusing destructive SQL in committed migrations:\n- ${preview}`
    );
  }
  console.log(
    `[schema] Scanned ${migrationInspection.scanned.length} migration(s); no destructive SQL.`
  );

  // After host and identity guards, before migrate diff and migrate deploy.
  // Rewrites only the two renamed volunteer ledger rows. A database that
  // recorded the old directory names would otherwise re-apply that SQL.
  const renameLedger = input.renameLedger ?? connectAndApplyLedgerRenames;
  await renameLedger(databaseUrl);

  const diffResult = await readDiff();
  const inspection = inspectSchemaDiff(diffResult.stdout);
  if (!inspection.safe) {
    const preview = inspection.rejected
      .map((statement) => statement.trim().replace(/\s+/g, " ").slice(0, 180))
      .join("\n- ");
    throw new Error(
      `[schema] Refusing non-additive or unknown schema drift before production apply. Rejected statement(s):\n- ${preview}`
    );
  }

  if (inspection.approved.length === 0) {
    console.log(
      "[schema] Database already matches prisma/schema.prisma; still running migrate deploy for history catch-up."
    );
  } else {
    console.log(
      `[schema] ${inspection.approved.length} pending additive change(s): ${summarizeApprovedOperations(inspection.approved)}.`
    );
  }

  const deployResult = await retryTransientDatabaseOperation(
    () => runCommand(prismaExecutable, ["migrate", "deploy"], prismaUrl),
    {
      delaysMs: MIGRATE_DEPLOY_RETRY_DELAYS_MS,
      onRetry: ({ nextAttempt, maxAttempts, delayMs, error }) => {
        console.warn(
          `[schema] ${describeTransientRetry(error)}; retrying migrate deploy in ${delayMs / 1_000}s (attempt ${nextAttempt}/${maxAttempts}).`
        );
      },
    }
  );
  printCommandOutput(deployResult);

  await (input.verifyIndexes ?? verifyDsarIndexes)(databaseUrl, migrationsDir);

  const verification = inspectSchemaDiff((await readDiff()).stdout);
  if (verification.approved.length > 0 || verification.rejected.length > 0) {
    throw new Error(
      "[schema] migrate deploy completed, but the database still differs from prisma/schema.prisma. A migration may be missing for a schema change — add it and re-run production-migrate."
    );
  }
  console.log(
    "[schema] Production migrations applied via migrate deploy; database matches prisma/schema.prisma."
  );
}

function writeGitHubOutput(pairs) {
  const dest = process.env.GITHUB_OUTPUT;
  const lines = [];
  for (const [key, value] of Object.entries(pairs)) {
    assertSafeToken(key, key);
    assertSafeToken(key, value);
    lines.push(`${key}=${value}`);
  }
  const payload = `${lines.join("\n")}\n`;
  if (dest) {
    fs.appendFileSync(dest, payload);
  }
  process.stdout.write(payload);
}

export async function main() {
  // Missing, empty, and literal false keep the historical apply path.
  // Only literal true may enter the ephemeral lifecycle. Every other raw
  // value throws here, before Neon and before SQL.
  if (
    parseEphemeralRehearsalFlag(
      process.env.PRODUCTION_MIGRATE_EPHEMERAL_REHEARSAL
    )
  ) {
    const context = contextFromProcessEnv(process.env, repositoryRoot);
    const identity = assertStrictProducerContext(context);
    // fetchNeonConnectionUri selects process.env.NEON_ROLE_NAME || "neondb_owner".
    // The strict context above only sees PRODUCTION_MIGRATE_ROLE. Refuse the
    // effective selector before any client or provider request. Do not trim,
    // clear, or rewrite the raw value; whitespace is an override.
    const neonRoleName = process.env.NEON_ROLE_NAME;
    if (
      neonRoleName != null &&
      neonRoleName !== "" &&
      neonRoleName !== POLICY.role
    ) {
      throw new Error("strict context refused: role");
    }
    const runnerTemp = process.env.RUNNER_TEMP;
    const admissionPath = resolveAdmissionPath(runnerTemp, identity.runAttempt);
    const receiptDir = resolveReceiptDir(runnerTemp);
    if (process.env.PRODUCTION_REHEARSAL_ADMISSION_FILE !== admissionPath) {
      throw new Error("admission path is missing");
    }
    if (process.env.PRODUCTION_REHEARSAL_RECEIPT_DIR !== receiptDir) {
      throw new Error("admission path is missing");
    }
    const admissionBytes = fs.readFileSync(admissionPath);
    const sealed = readTrustedInstallMap(repositoryRoot, identity.install);
    const client = createFixedOriginClient({
      apiKey: process.env.NEON_API_KEY,
      projectId: sealed.projectId,
      fetchImpl: globalThis.fetch,
    });
    const childName = ownedChildName(identity.runId, identity.runAttempt);
    return runEphemeralLifecycle({
      context,
      client,
      admissionBytes,
      admissionSha256: process.env.PRODUCTION_REHEARSAL_ADMISSION_SHA256,
      artifactId: process.env.PRODUCTION_REHEARSAL_ADMISSION_ARTIFACT_ID,
      runnerTemp,
      resolveChildUri: () =>
        resolveProductionDatabaseUrl({
          install: identity.install,
          rehearsalTarget: childName,
        }),
      apply: async (spec) => {
        const databaseUrl = spec.databaseUrl;
        // Never log the URL. Mask password fragment if present for GH Actions.
        try {
          const password = new URL(databaseUrl).password;
          if (password) {
            console.log(`::add-mask::${password}`);
          }
        } catch {
          // assertProductionDatabaseUrl / assertRehearsalDatabaseUrl will fail closed next.
        }
        console.log(`::add-mask::${databaseUrl}`);
        // Ledger-rename preflight stays inside applyProductionMigrations (#384).
        await applyProductionMigrations({
          databaseUrl,
          install: spec.install,
          expectedHost: spec.expectedHost,
          allowNonProductionHost: spec.allowNonProductionHost,
          driftTarget: resolveDriftTarget(),
        });
      },
    });
  }

  assertInstallInWorkflowContext();
  const install = resolveInstallName();
  // Fail before touching Neon if the install is unknown or has no
  // controlled apply path, so the error names the real problem.
  const target = assertInstallHasControlledApplyPath(
    loadInstallProductionNeonTarget(install)
  );
  const rehearsalTarget = resolveRehearsalTarget();
  const databaseUrl = await resolveProductionDatabaseUrl({
    install,
    rehearsalTarget,
  });
  // Never log the URL. Mask password fragment if present for GH Actions.
  try {
    const password = new URL(databaseUrl).password;
    if (password) {
      console.log(`::add-mask::${password}`);
    }
  } catch {
    // assertProductionDatabaseUrl / assertRehearsalDatabaseUrl will fail closed next.
  }
  console.log(`::add-mask::${databaseUrl}`);
  await applyProductionMigrations({
    databaseUrl,
    install,
    expectedHost: target.endpointFingerprint,
    allowNonProductionHost: Boolean(rehearsalTarget),
    driftTarget: resolveDriftTarget(),
  });
}

/**
 * Trusted-position helpers the workflow invokes before any secret is in
 * scope. These are data/control-plane operations on the trusted checkout
 * plus the pinned SQL tree — never the pinned script.
 *
 * @param {string[]} argv
 */
export function dispatchTrustedCli(argv) {
  const args = argv.slice(2);
  // Only zero arguments may fall through to main() / apply. Any token
  // we do not recognize must throw with the offending token named —
  // returning null used to mean "call main()", so `--oops` applied.
  if (args.length === 0) {
    return null;
  }

  const command = args[0];
  const rest = args.slice(1);

  if (command === "--assert-prefix") {
    if (rest.length > 2) {
      throw new Error(
        `${UNKNOWN_CLI_ARGUMENT_MESSAGE}: ${JSON.stringify(rest[2])}`
      );
    }
    const pinnedDir = rest[0];
    const trustedDir = rest[1];
    if (!pinnedDir || !trustedDir) {
      throw new Error(
        "usage: apply-production-migrations.mjs --assert-prefix <pinnedDir> <trustedDir>"
      );
    }
    const result = assertPinnedMigrationsAreTrustedPrefix(
      pinnedDir,
      trustedDir
    );
    writeGitHubOutput({
      drift_target: result.strictPrefix ? "migrations" : "schema",
      pinned_count: String(result.pinned.length),
      trusted_count: String(result.trusted.length),
      strict_prefix: result.strictPrefix ? "true" : "false",
    });
    return result;
  }

  if (command === "--stage-pinned-sql") {
    if (rest.length > 2) {
      throw new Error(
        `${UNKNOWN_CLI_ARGUMENT_MESSAGE}: ${JSON.stringify(rest[2])}`
      );
    }
    const pinnedDir = rest[0];
    const workspaceDir =
      rest[1] ?? path.join(repositoryRoot, "prisma", "migrations");
    if (!pinnedDir) {
      throw new Error(
        "usage: apply-production-migrations.mjs --stage-pinned-sql <pinnedDir> [workspaceDir]"
      );
    }
    return stagePinnedMigrationSql({
      pinnedMigrationsDir: pinnedDir,
      workspaceMigrationsDir: workspaceDir,
    });
  }

  if (command === "--resolve-install") {
    if (rest.length > 0) {
      throw new Error(
        `${UNKNOWN_CLI_ARGUMENT_MESSAGE}: ${JSON.stringify(rest[0])}`
      );
    }
    assertInstallInWorkflowContext();
    const install = resolveInstallName();
    const target = assertInstallHasControlledApplyPath(
      loadInstallProductionNeonTarget(install)
    );
    writeGitHubOutput({
      branch: assertSafeToken(
        "controlledApplyBranch",
        target.controlledApplyBranch
      ),
      neon_project: assertSafeToken("projectId", target.projectId),
      neon_branch: assertSafeToken("neon.production.branch", target.branch),
      neon_db: assertSafeToken("databaseName", target.databaseName),
    });
    return target;
  }

  if (command === "--assert-install-choices") {
    if (rest.length > 0) {
      throw new Error(
        `${UNKNOWN_CLI_ARGUMENT_MESSAGE}: ${JSON.stringify(rest[0])}`
      );
    }
    return assertCommittedWorkflowInstallChoices();
  }

  throw new Error(
    `${UNKNOWN_CLI_ARGUMENT_MESSAGE}: ${JSON.stringify(command)}`
  );
}

const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  Promise.resolve()
    .then(() => {
      const handled = dispatchTrustedCli(process.argv);
      if (handled !== null) return handled;
      return main();
    })
    .catch((error) => {
      if (error?.result) printCommandOutput(error.result);
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
