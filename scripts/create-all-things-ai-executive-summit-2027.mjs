#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/*
 * create-all-things-ai-executive-summit-2027.mjs
 *
 * Creates the "all-things-ai-executive-summit-2027" Event (All Things AI
 * Executive Summit, April 21, 2027, Raleigh) on one explicitly named
 * database. Same shape as the other All Things AI 2027 data scripts
 * (import-all-things-ai-2027-event.mjs, configure-all-things-ai-2027-*.mjs,
 * import-all-things-ai-2027-tickets.mjs): explicit TARGET_DATABASE_URL, no
 * .env reading, one event only, never deletes.
 *
 * What it writes (definition: scripts/lib/all-things-ai-executive-summit-2027.mjs):
 *   - Venue "Venue to be announced", Raleigh NC — resolved by (name, city),
 *     created only if missing, never modified.
 *   - Event row: PUBLISHED, ticket sales closed, no ticket types, CFP and
 *     scholarships closed. Screened participation — interest goes through
 *     the event's save-the-date signup.
 *
 * It does NOT create ticket types, sessions, tracks, registrations, or
 * anything that can take money.
 *
 * If the event already exists, it prints the field differences and changes
 * nothing unless --sync is also passed (so organizer edits made in the admin
 * UI are never silently reverted).
 *
 * Usage (operator-run; run against Preview first, then Production):
 *   TARGET_DATABASE_URL="<url>" node scripts/create-all-things-ai-executive-summit-2027.mjs --dry-run
 *   TARGET_DATABASE_URL="<url>" node scripts/create-all-things-ai-executive-summit-2027.mjs --apply
 *   TARGET_DATABASE_URL="<url>" node scripts/create-all-things-ai-executive-summit-2027.mjs --apply --sync
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";
import { syncSummitEvent } from "./lib/all-things-ai-executive-summit-2027.mjs";

const dryRun = process.argv.includes("--dry-run");
const apply = process.argv.includes("--apply");
const sync = process.argv.includes("--sync");

if (dryRun === apply) {
  console.error("🛑 Pass exactly one mode: --dry-run or --apply.");
  process.exit(1);
}

const targetUrl = process.env.TARGET_DATABASE_URL;
if (!targetUrl) {
  console.error(
    "🛑 TARGET_DATABASE_URL must be set explicitly.\n" +
      "   This script never reads .env files and never assumes a default DB."
  );
  process.exit(1);
}

let targetHost = "(unparseable)";
try {
  targetHost = new URL(targetUrl).hostname;
} catch {
  console.error("🛑 TARGET_DATABASE_URL is not a valid URL.");
  process.exit(1);
}

const prisma = createPrismaClient(targetUrl);

async function main() {
  await syncSummitEvent(prisma, {
    apply,
    sync,
    targetLabel: targetHost,
    log: (line) => console.log(line),
  });
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
