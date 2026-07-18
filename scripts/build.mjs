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
import { retryTransientDatabaseOperation } from "./retry-transient-database.mjs";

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
      onRetry: ({ nextAttempt, maxAttempts, delayMs }) => {
        console.warn(
          `[schema] Database connection unavailable; retrying drift check in ${delayMs / 1_000}s (attempt ${nextAttempt}/${maxAttempts}).`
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
    console.log("[schema] Database already matches prisma/schema.prisma.");
  } else {
    console.log(
      `[schema] Approved ${inspection.approved.length} additive statement(s): ${summarizeApprovedOperations(inspection.approved)}.`
    );
    const pushResult = await run(
      prismaExecutable,
      ["db", "push", "--skip-generate"],
      databaseUrl
    );
    printCommandOutput(pushResult);

    const verification = inspectSchemaDiff(
      (await readSchemaDiff(databaseUrl)).stdout
    );
    if (verification.approved.length > 0 || verification.rejected.length > 0) {
      throw new Error(
        "[schema] Schema apply returned success, but the database still differs from prisma/schema.prisma."
      );
    }
    console.log("[schema] Additive schema apply completed.");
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
