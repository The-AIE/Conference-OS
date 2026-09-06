#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./lib/is-main.mjs";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";
import {
  manifestSha256,
  runRecordingImport,
} from "./lib/ata-2026-recording-import.mjs";

export const TARGET_URL_ENV = "ATA_2026_RECORDING_TARGET_URL";
export const MANIFEST_URL = new URL(
  "../prisma/import-data/ata-2026-recordings.json",
  import.meta.url,
);

export function parseArgs(argv) {
  let mode = "dry-run";
  let expectedManifestSha256 = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      if (mode !== "dry-run") throw new Error("choose only one import mode");
      mode = "dry-run";
    } else if (arg === "--apply") {
      if (mode !== "dry-run" || argv.includes("--dry-run")) throw new Error("choose only one import mode");
      mode = "apply";
    } else if (arg === "--rehearse-rollback") {
      if (mode !== "dry-run" || argv.includes("--dry-run")) throw new Error("choose only one import mode");
      mode = "rehearsal";
    } else if (arg === "--manifest-sha256") {
      const value = argv[index + 1];
      if (!value || !/^[a-f0-9]{64}$/.test(value)) throw new Error("--manifest-sha256 requires 64 lowercase hex characters");
      expectedManifestSha256 = value;
      index += 1;
    } else {
      throw new Error(`unknown argument ${arg}`);
    }
  }
  if (mode !== "dry-run" && !expectedManifestSha256) {
    throw new Error("write-capable modes require --manifest-sha256");
  }
  return { mode, expectedManifestSha256 };
}

export function assertNonproductionTarget(databaseUrl, env = process.env) {
  if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
    throw new Error(`${TARGET_URL_ENV} must be supplied explicitly`);
  }
  if (String(env.VERCEL_ENV ?? "").trim().toLowerCase() === "production") {
    throw new Error("ATA 2026 recording import refuses a Production environment");
  }
  if (isProductionDatabaseHost(databaseUrl)) {
    throw new Error("ATA 2026 recording import target cannot be proven nonproduction");
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const databaseUrl = env[TARGET_URL_ENV];
  assertNonproductionTarget(databaseUrl, env);
  const manifest = JSON.parse(fs.readFileSync(fileURLToPath(MANIFEST_URL), "utf8"));
  const digest = manifestSha256(manifest);
  if (args.expectedManifestSha256 && args.expectedManifestSha256 !== digest) {
    throw new Error("manifest SHA-256 does not match --manifest-sha256");
  }

  const { createPrismaClient } = await import("./lib/prisma-client.mjs");
  const db = createPrismaClient(databaseUrl);
  try {
    const receipt = await runRecordingImport(db, manifest, { mode: args.mode });
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
    if (args.mode !== "dry-run" && receipt.applyBlockedBy.length > 0) {
      process.exitCode = 1;
    }
    return receipt;
  } finally {
    await db.$disconnect();
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
