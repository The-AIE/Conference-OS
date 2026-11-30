#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getMainModuleStatus } from "./lib/is-main.mjs";
import fs from "node:fs";
import path from "node:path";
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
  evaluateMigrateDeploy,
  productionPendingDriftMessage,
  skipMigrateDeployMessage,
} from "./migrate-deploy-policy.mjs";
import { assertBuildHardeningPass } from "./hardening-pass.mjs";
import { assignNextPublicAppUrl } from "./build-app-url.mjs";
import { connectAndApplyLedgerRenames, isDatabaseUrlTargetAmbiguous } from "./migration-ledger-renames.mjs";
import {
  assertProductionDatabaseNotStamped,
  isStampClientLoadFailure,
  isStampTlsReadFailure,
  isStampedDatabaseRefusal,
} from "./build-disposable-stamp.mjs";

/**
 * A fail-closed gate has to be diagnosable, or it stops being a gate and
 * becomes a wall.
 *
 * The rejection messages used to slice statements at 180 (drift) and 120
 * (migrations) characters. That truncates exactly the part that explains
 * WHY something was rejected: an ALTER TABLE lists its clauses in order,
 * so the additive `ADD COLUMN`s print and the one offending clause that
 * actually tripped the classifier falls off the end. The visible prefix
 * then looks perfectly benign, which is worse than printing nothing —
 * it invites the reader to conclude the guard is wrong.
 *
 * #1357: production deploys were blocked for days behind a message whose
 * readable half was four innocuous ADD COLUMNs. Cap generously, and when
 * the cap does bite, say so rather than eliding silently.
 */
const STATEMENT_PREVIEW_LIMIT = 2000;

function previewStatement(statement, limit = STATEMENT_PREVIEW_LIMIT) {
  const normalized = String(statement).trim().replace(/\s+/g, " ");
  if (normalized.length <= limit) return normalized;
  const dropped = normalized.length - limit;
  return `${normalized.slice(0, limit)} … [truncated ${dropped} of ${normalized.length} characters]`;
}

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
const npmExecutable = process.platform === "win32" ? "npm.cmd" : "npm";
const allowedVercelEnvironments = new Set([
  "development",
  "preview",
  "production",
]);

function run(command, args, databaseUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot,
      env: process.env,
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
  if (result.stdout.trim()) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr.trim()) {
    process.stderr.write(result.stderr);
  }
}

function describeTransientRetry(error) {
  if (isTransientMigrateAdvisoryLockFailure(error)) {
    return "migrate advisory lock busy (P1002)";
  }
  return "database connection unavailable";
}

async function readSchemaDiff(databaseUrl, runCommand) {
  return retryTransientDatabaseOperation(
    () =>
      runCommand(
        prismaExecutable,
        // Prisma 7 flag names: --from-url is gone (the live database is read
        // through the config file's datasource, which prisma.config.ts fills
        // from DATABASE_URL — passed to run() below), and
        // --to-schema-datamodel is now --to-schema.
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

async function main({
  createStampClient,
  runCommand = run,
} = {}) {
  const vercelEnvironment = process.env.VERCEL_ENV;
  const databaseUrl = process.env.DATABASE_URL;

  if (
    process.env.VERCEL !== "1" ||
    !vercelEnvironment ||
    !allowedVercelEnvironments.has(vercelEnvironment)
  ) {
    throw new Error(
      "scripts/build.mjs may apply schema only inside a recognized Vercel build. Use npm run build locally."
    );
  }

  // Only when unset. Off this branch (VERCEL !== 1) the script has already
  // thrown, so a local build does not rewrite the variable.
  assignNextPublicAppUrl(process.env);

  // Site hardening pass (issue #667): registers existing fail-closed guards
  // (Clerk production keys #120, DB isolation #229, secrets encryption key
  // #637) as graded checks. Still throws on fail severity — does not weaken
  // any prior deploy gate. Local `npm run build` never reaches this script
  // (VERCEL≠1). Full CLI report: `npm run harden`.
  assertBuildHardeningPass(process.env);

  if (!databaseUrl) {
    throw new Error(
      `DATABASE_URL is required for the ${vercelEnvironment} Vercel build.`
    );
  }

  let databaseHost;
  try {
    databaseHost = new URL(databaseUrl).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }

  if (vercelEnvironment === "production") {
    try {
      await retryTransientDatabaseOperation(
        () => assertProductionDatabaseNotStamped(databaseUrl, createStampClient),
        {
          onRetry: ({ nextAttempt, maxAttempts, delayMs, error }) => {
            console.warn(
              `[disposable-stamp] ${describeTransientRetry(error)}; retrying disposable-stamp check in ${delayMs / 1_000}s (attempt ${nextAttempt}/${maxAttempts}).`
            );
          },
        },
      );
    } catch (error) {
      if (
        isStampClientLoadFailure(error)
        || isStampTlsReadFailure(error)
        || isStampedDatabaseRefusal(error)
        || isDatabaseUrlTargetAmbiguous(error)
      ) {
        throw error;
      }
      // Never log the raw client error: it can contain connection credentials.
      console.warn(
        "[disposable-stamp] Warning: database-read failure; disposable stamp could not be read. Continuing with the schema-diff check.",
      );
    }
  }

  console.log(
    `[schema] Checking ${vercelEnvironment} database drift on ${databaseHost}.`
  );

  // Inspect committed migration SQL for destructive statements (DROP/TRUNCATE/…)
  // before any deploy. Schema-diff alone can miss data-destroying migrations that
  // leave the final Prisma schema unchanged.
  const migrationsDir = path.join(repositoryRoot, "prisma", "migrations");
  const migrationInspection = inspectCommittedMigrations(migrationsDir, fs);
  if (!migrationInspection.safe) {
    const hidden = migrationInspection.rejected.length - 8;
    const preview = migrationInspection.rejected
      .slice(0, 8)
      .map((item) => `${item.migration}: ${item.reason} — ${previewStatement(item.statement)}`)
      .join("\n- ");
    throw new Error(
      `[schema] Refusing destructive SQL in committed migrations:\n- ${preview}` +
        (hidden > 0 ? `\n(+${hidden} further rejected statement(s) not shown)` : "")
    );
  }
  console.log(
    `[schema] Scanned ${migrationInspection.scanned.length} migration(s); no destructive SQL.`
  );

  const diffResult = await readSchemaDiff(databaseUrl, runCommand);
  const inspection = inspectSchemaDiff(diffResult.stdout);

  if (!inspection.safe) {
    // Wrap the callback: bare `.map(previewStatement)` feeds the array index
    // into the `limit` parameter, so index 0 truncates to zero characters.
    const preview = inspection.rejected
      .map((statement) => previewStatement(statement))
      .join("\n- ");
    throw new Error(
      `[schema] Refusing non-additive or unknown schema drift. ` +
        `${inspection.rejected.length} rejected statement(s):\n- ${preview}`
    );
  }

  if (inspection.approved.length === 0) {
    console.log(
      "[schema] Database already matches prisma/schema.prisma."
    );
  } else {
    console.log(
      `[schema] ${inspection.approved.length} pending additive change(s): ${summarizeApprovedOperations(inspection.approved)}.`
    );
  }

  // Apply committed migrations with full recorded history (issue #89), except
  // on production (#1290): production apply is decoupled into the post-release
  // workflow (scripts/apply-production-migrations.mjs /
  // .github/workflows/production-migrate.yml). The additive gate above still
  // refuses non-additive/unknown live drift so a schema/DB mismatch surfaces
  // loudly in the build log — only the *apply* moved out of the build.
  //
  // Preview/dev still apply here when there is pending additive drift so
  // schema PRs prove their migration (#678 skips the advisory lock when the
  // schema already matches). Never reintroduce `db push` here.
  //
  // A preview/branch build pointed at any install production host (the
  // protected-host list, not only the canonical shared production database)
  // fails closed (#1097). A silent skip is how that applied undetected.
  const migrateDecision = evaluateMigrateDeploy({
    vercelEnvironment,
    approvedDriftCount: inspection.approved.length,
    databaseUrl,
  });
  if (
    migrateDecision.reason === "refuse-protected-production-host" &&
    vercelEnvironment !== "production"
  ) {
    // Preview/dev pointed at an install production host is a
    // configuration error (#1097). Production + protected host is the
    // expected protected-host identity — refuse the apply, do not fail
    // the deploy. Apply is the production-migrate workflow's job.
    throw new Error(
      migrateDecision.warning ??
        skipMigrateDeployMessage(vercelEnvironment, {
          databaseUrl,
          reason: migrateDecision.reason,
        }),
    );
  }
  if (!migrateDecision.run) {
    console.log(
      skipMigrateDeployMessage(vercelEnvironment, {
        databaseUrl,
        reason: migrateDecision.reason,
      }),
    );
    if (
      vercelEnvironment === "production" &&
      inspection.approved.length > 0
    ) {
      console.log(productionPendingDriftMessage(inspection.approved.length));
    }
  } else {
    if (inspection.approved.length === 0) {
      console.log(
        "[schema] Running migrate deploy to apply any unrecorded migrations."
      );
    }

    // Old volunteer directory names in _prisma_migrations would make this
    // deploy re-apply SQL that is already in the database. Rewrite those
    // two rows first. No-op when the table or the old names are absent.
    await connectAndApplyLedgerRenames(databaseUrl);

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

    const verification = inspectSchemaDiff(
      (await readSchemaDiff(databaseUrl, runCommand)).stdout
    );
    if (verification.approved.length > 0 || verification.rejected.length > 0) {
      throw new Error(
        "[schema] migrate deploy completed, but the database still differs from prisma/schema.prisma. A migration may be missing for a schema change — add it and redeploy."
      );
    }
    console.log(
      "[schema] Migrations applied via migrate deploy; database matches prisma/schema.prisma."
    );
  }

  console.log("[build] Starting Next.js production build.");
  const buildResult = await runCommand(
    npmExecutable,
    ["run", "build"],
    databaseUrl
  );
  printCommandOutput(buildResult);
}

export async function runVercelBuild(options) {
  try {
    await main(options);
  } catch (error) {
    if (error?.result) {
      printCommandOutput(error.result);
    }
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

const mainModuleStatus = getMainModuleStatus(import.meta.url);
if (mainModuleStatus === "main") {
  await runVercelBuild();
} else if (mainModuleStatus === "unknown") {
  // A directly executed build must never silently succeed if its entry path
  // disappears or cannot be verified. Imports remain safe for unit tests.
  console.error("[build] Unable to verify the build script entry point; refusing to skip the build.");
  process.exitCode = 1;
}
