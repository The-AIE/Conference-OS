#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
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
  shouldRunMigrateDeploy,
  skipMigrateDeployMessage,
} from "./migrate-deploy-policy.mjs";
import { assertBuildDatabaseIsolation } from "./database-env-guard.mjs";
import { assertSecretsEncryptionKey } from "./secrets-encryption-key-guard.mjs";
import { assertClerkProductionKeys } from "./clerk-production-keys.mjs";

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

async function readSchemaDiff(databaseUrl) {
  return retryTransientDatabaseOperation(
    () =>
      run(
        prismaExecutable,
        [
          "migrate",
          "diff",
          "--from-url",
          databaseUrl,
          "--to-schema-datamodel",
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

async function main() {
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

  // Production must not ship with Clerk development keys (issue #120).
  // Preview/Development keep pk_test_/sk_test_. Local `npm run build` never
  // reaches this script (VERCEL≠1). See docs/runbooks/issue-120-clerk-production-keys.md.
  if (vercelEnvironment === "production") {
    assertClerkProductionKeys(process.env);
  }

  if (!databaseUrl) {
    throw new Error(
      `DATABASE_URL is required for the ${vercelEnvironment} Vercel build.`
    );
  }

  // Issue #229: fail closed if Preview/Development would use Production Neon.
  assertBuildDatabaseIsolation(databaseUrl, vercelEnvironment);

  // Issue #637: production hard-assert for SECRETS_ENCRYPTION_KEY so PII
  // encryption cannot silently no-op. No-ops outside production.
  assertSecretsEncryptionKey(process.env);

  let databaseHost;
  try {
    databaseHost = new URL(databaseUrl).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a valid URL.");
  }

  console.log(
    `[schema] Checking ${vercelEnvironment} database drift on ${databaseHost}.`
  );

  const diffResult = await readSchemaDiff(databaseUrl);
  const inspection = inspectSchemaDiff(diffResult.stdout);

  if (!inspection.safe) {
    const preview = inspection.rejected
      .map((statement) => statement.trim().replace(/\s+/g, " ").slice(0, 180))
      .join("\n- ");
    throw new Error(
      `[schema] Refusing non-additive or unknown schema drift. Rejected statement(s):\n- ${preview}`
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

  // Apply committed migrations with full history + rollback (issue #89).
  // Production's `_prisma_migrations` was reconciled on 2026-07-22 via a
  // verified `migrate resolve --applied` walk (rehearsed on a COW clone of
  // prod first), so `migrate deploy` now applies cleanly — replacing the
  // historical `db push --skip-generate`, which left no migration history and
  // no rollback. The additive gate above still refuses any non-additive drift
  // before we apply; the post-verify below confirms the database matches
  // prisma/schema.prisma afterward. Never reintroduce `db push` here.
  //
  // Issue #678: preview/dev skip migrate deploy when there is no additive
  // drift so overlapping non-schema builds do not contend on the Prisma
  // advisory lock. Production always runs migrate deploy. When we do run it,
  // P1002 lock timeouts are retried with longer backoff.
  if (
    !shouldRunMigrateDeploy({
      vercelEnvironment,
      approvedDriftCount: inspection.approved.length,
    })
  ) {
    console.log(skipMigrateDeployMessage(vercelEnvironment));
  } else {
    if (inspection.approved.length === 0) {
      console.log(
        "[schema] Running migrate deploy to apply any unrecorded migrations."
      );
    }

    const deployResult = await retryTransientDatabaseOperation(
      () => run(prismaExecutable, ["migrate", "deploy"], databaseUrl),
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
      (await readSchemaDiff(databaseUrl)).stdout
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
  const buildResult = await run(
    npmExecutable,
    ["run", "build"],
    databaseUrl
  );
  printCommandOutput(buildResult);
}

main().catch((error) => {
  if (error?.result) {
    printCommandOutput(error.result);
  }
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
