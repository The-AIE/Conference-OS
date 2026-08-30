/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1352 Idempotent backfill: one SpeakerApplicant per normalized CFP email,
 * plus sessionId repair for ACCEPTED submissions with an unambiguous
 * same-event title match.
 *
 * Why a separate script (not migration SQL):
 *   `scripts/migration-lint.mjs` / schema-diff-guard classify INSERT/UPDATE
 *   as non-additive. The committed migration is DDL-only (CREATE TABLE /
 *   ADD COLUMN / indexes / FKs). `CfpSubmission.applicantId` stays nullable
 *   so a delayed backfill is benign.
 *
 * Usage:
 *   npx tsx scripts/backfill-speaker-applicant.ts
 *   npx tsx scripts/backfill-speaker-applicant.ts --apply
 *   npx tsx scripts/backfill-speaker-applicant.ts --apply --batch-size=100
 *
 * Dry-run is the default. Re-runs key on emailNorm and skip submissions
 * whose applicantId already points at a matching SpeakerApplicant.
 *
 * Completion receipt: an AuditLog row with action
 * `cfp.speaker_applicant.backfill.complete`.
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  parseSpeakerApplicantBackfillArgs,
  runSpeakerApplicantBackfill,
  type SpeakerApplicantBackfillDb,
} from "@/lib/speaker-applicant-backfill";
import { isMainModule } from "./lib/is-main.mjs";

async function main() {
  const { apply, batchSize } = parseSpeakerApplicantBackfillArgs(
    process.argv.slice(2),
  );
  const prisma = createPrismaClient();
  try {
    const receipt = await runSpeakerApplicantBackfill(
      prisma as unknown as SpeakerApplicantBackfillDb,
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

const invokedDirectly = isMainModule(import.meta.url);

if (invokedDirectly) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
