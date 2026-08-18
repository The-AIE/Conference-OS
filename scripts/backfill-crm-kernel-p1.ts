/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * CRM kernel P1: companion-column backfill + sponsor_deal pipeline seed.
 *
 * Why a separate script (not migration SQL):
 *   `scripts/migration-lint.mjs` / schema-diff-guard classify INSERT/UPDATE
 *   as non-additive. The committed migration is DDL-only (ADD COLUMN /
 *   CREATE TABLE / indexes / FKs). Readers dual-read (prefer the string
 *   companion, fall back to the frozen enum) so they stay correct before
 *   this script runs — a delayed backfill is benign, not an outage.
 *
 * Usage:
 *   npx tsx scripts/backfill-crm-kernel-p1.ts
 *   npx tsx scripts/backfill-crm-kernel-p1.ts --apply
 *   npx tsx scripts/backfill-crm-kernel-p1.ts --apply --batch-size=100
 *
 * Dry-run is the default. Re-runs are a no-op (WHERE dest IS NULL; ensure
 * skips existing pipeline/stage rows). Resolves the real pipeline id so a
 * pre-existing row with a different id still parents stages correctly.
 *
 * Completion receipt: an AuditLog row with action
 * `crm.kernel_p1.backfill.complete`. See
 * docs/runbooks/crm-kernel-p1-backfill.md.
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  parseCrmKernelP1BackfillArgs,
  runCrmKernelP1Backfill,
  type KernelP1BackfillDb,
} from "@/lib/crm/kernel-p1-backfill";

async function main() {
  const { apply, batchSize } = parseCrmKernelP1BackfillArgs(
    process.argv.slice(2),
  );
  const prisma = createPrismaClient();
  try {
    const receipt = await runCrmKernelP1Backfill(
      prisma as unknown as KernelP1BackfillDb,
      { apply, batchSize },
    );
    console.log(JSON.stringify(receipt, null, 2));
    if (!apply) {
      console.log("Dry-run only. Pass --apply to write rows.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  process.argv[1].includes("backfill-crm-kernel-p1");

if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
