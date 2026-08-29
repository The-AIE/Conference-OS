#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1106 — re-host externally hosted install imagery onto UploadThing.
 *
 * Implementation (typechecked + unit-tested):
 *   src/lib/ingest-external-images.ts
 *
 * Uploads reuse the same UploadThing provider as the #1099 `eventImage`
 * route (`src/app/api/uploadthing/core.ts` / `src/lib/event-image-upload.ts`)
 * via `UTApi.uploadFiles`. MIME/size caps match that route for images;
 * slide decks use the project-attachment allowlist (PDF/PPTX).
 *
 * Usage:
 *   node scripts/ingest-external-images.mjs --dry-run
 *   node scripts/ingest-external-images.mjs --dry-run --json
 *   node scripts/ingest-external-images.mjs --live
 *   node scripts/ingest-external-images.mjs --live --allow-protected-db
 *
 * Default is dry-run. --live against a protected DATABASE_URL is refused
 * unless --allow-protected-db is set (owner-gated; do not run that from
 * an agent worktree against ATA production).
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMPLEMENTATION = path.join(
  ROOT,
  "src",
  "lib",
  "ingest-external-images.ts",
);

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", IMPLEMENTATION, ...process.argv.slice(2)],
  { stdio: "inherit", cwd: ROOT, env: process.env },
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status === null ? 1 : result.status);
