#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Controlled production schema apply (#1290).
 *
 * Production `prisma migrate deploy` no longer runs inside the Vercel build
 * (scripts/build.mjs). This script is the post-release apply path:
 *   .github/workflows/production-migrate.yml via explicit workflow_dispatch.
 *
 * Safety chain (same gates as the historical build path, without blocking
 * the Next.js build):
 *   1. Resolve DATABASE_URL (env, or Neon API for the canonical prod project)
 *   2. Refuse non-production hosts
 *   3. inspectCommittedMigrations — destructive SQL fail-closed
 *   4. prisma migrate diff + inspectSchemaDiff — non-additive fail-closed
 *   5. prisma migrate deploy (with advisory-lock retries)
 *   6. zero-drift verify
 *
 * Preview/dev still apply inside the Vercel build under migrate-deploy-policy
 * (#678). This script is production-only and must never be pointed at nonprod.
 */

import { spawn } from "node:child_process";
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
  PRODUCTION_DATABASE_HOST_MARKER,
  resolveProtectedDatabaseHosts,
} from "./protected-database-hosts.mjs";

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
const NEON_API = "https://console.neon.tech/api/v2";
const NEON_API_TIMEOUT_MS = 15_000;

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
      env: { ...process.env, DATABASE_URL: databaseUrl },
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
 * Load the canonical production Neon project/branch for conference-os-vercel.
 * @param {string} [mapPath]
 * @param {{ readFileSync: Function }} [fsModule]
 */
export function loadCanonicalProductionNeonTarget(
  mapPath = DEFAULT_INSTALL_MAP,
  fsModule = fs
) {
  const raw = fsModule.readFileSync(mapPath, "utf8");
  const parsed = JSON.parse(raw);
  const prod = parsed?.installs?.["conference-os-vercel"]?.neon?.production;
  if (!prod?.projectId || !prod?.branch) {
    throw new Error(
      "config/install-database-map.json missing conference-os-vercel.neon.production projectId/branch"
    );
  }
  return {
    projectId: String(prod.projectId),
    branch: String(prod.branch),
    databaseName: String(parsed.defaultDatabaseName || "neondb"),
  };
}

/**
 * @param {string} databaseUrl
 * @param {{ hosts?: string[] }} [options]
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
  const hosts = options.hosts ?? resolveProtectedDatabaseHosts();
  if (!matchesProtectedDatabaseHost(host, hosts)) {
    throw new Error(
      `Refusing production migrate apply against non-production host "${host}". ` +
        `Expected a protected production marker (e.g. ${PRODUCTION_DATABASE_HOST_MARKER}).`
    );
  }
  return host;
}

/**
 * Fetch a direct (non-pooler) connection URI for the production Neon branch.
 * Prefer DATABASE_URL when already set (tests / operator override).
 *
 * @param {{
 *   apiKey?: string,
 *   mapPath?: string,
 *   fetchImpl?: typeof fetch,
 *   fsModule?: { readFileSync: Function },
 * }} [options]
 * @returns {Promise<string>}
 */
export async function resolveProductionDatabaseUrl(options = {}) {
  if (process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim();
  }

  const apiKey = options.apiKey ?? process.env.NEON_API_KEY;
  if (!apiKey) {
    throw new Error(
      "Production migrate apply needs DATABASE_URL or NEON_API_KEY to resolve the canonical production connection string."
    );
  }

  const target = loadCanonicalProductionNeonTarget(
    options.mapPath ?? DEFAULT_INSTALL_MAP,
    options.fsModule ?? fs
  );
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is not available to call the Neon API.");
  }

  const branchesResponse = await fetchWithTimeout(
    fetchImpl,
    `${NEON_API}/projects/${encodeURIComponent(target.projectId)}/branches`,
    {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
    }
  );
  if (!branchesResponse.ok) {
    throw new Error(
      `Neon list branches failed HTTP ${branchesResponse.status} for project ${target.projectId}`
    );
  }
  const branchesBody = await branchesResponse.json();
  const branch = (branchesBody.branches ?? []).find(
    (entry) => entry?.name === target.branch
  );
  if (!branch?.id) {
    throw new Error(
      `Neon project ${target.projectId} has no branch named "${target.branch}"`
    );
  }

  const roleName = process.env.NEON_ROLE_NAME || "neondb_owner";
  const uriUrl = new URL(
    `${NEON_API}/projects/${encodeURIComponent(target.projectId)}/connection_uri`
  );
  uriUrl.searchParams.set("branch_id", branch.id);
  uriUrl.searchParams.set("database_name", target.databaseName);
  uriUrl.searchParams.set("role_name", roleName);
  // Direct endpoint preferred for migrate deploy (matches rehearsal workflow).
  uriUrl.searchParams.set("pooled", "false");

  const uriResponse = await fetchWithTimeout(fetchImpl, uriUrl, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
  });
  if (!uriResponse.ok) {
    throw new Error(
      `Neon connection_uri failed HTTP ${uriResponse.status} for branch ${branch.id}`
    );
  }
  const uriBody = await uriResponse.json();
  const uri = uriBody?.uri;
  if (!uri || typeof uri !== "string") {
    throw new Error("Neon connection_uri response missing uri");
  }
  return uri;
}

async function readSchemaDiff(databaseUrl, runCommand = run) {
  return retryTransientDatabaseOperation(
    () =>
      runCommand(
        prismaExecutable,
        [
          "migrate",
          "diff",
          "--from-config-datasource",
          "--to-schema",
          "prisma/schema.prisma",
          "--script",
        ],
        databaseUrl
      ),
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
 * }} input
 */
export async function applyProductionMigrations(input) {
  const databaseUrl = input.databaseUrl;
  const runCommand = input.runCommand ?? run;
  const readDiff =
    input.readDiff ?? (() => readSchemaDiff(databaseUrl, runCommand));
  const fsModule = input.fsModule ?? fs;
  const root = input.repositoryRoot ?? repositoryRoot;

  const host = assertProductionDatabaseUrl(databaseUrl);
  console.log(`[schema] Production migrate apply targeting host ${host} (#1290).`);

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
    () => runCommand(prismaExecutable, ["migrate", "deploy"], databaseUrl),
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

export async function main() {
  const databaseUrl = await resolveProductionDatabaseUrl();
  // Never log the URL. Mask password fragment if present for GH Actions.
  try {
    const password = new URL(databaseUrl).password;
    if (password) {
      console.log(`::add-mask::${password}`);
    }
  } catch {
    // assertProductionDatabaseUrl will fail closed next.
  }
  console.log(`::add-mask::${databaseUrl}`);
  await applyProductionMigrations({ databaseUrl });
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((error) => {
    if (error?.result) printCommandOutput(error.result);
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
