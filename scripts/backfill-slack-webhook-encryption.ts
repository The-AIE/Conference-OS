/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * One-time backfill: seal legacy plaintext `SlackIntegration.webhookUrl`
 * values with AES-256-GCM (issue #502).
 *
 * Dual-read already works for mixed rows; this script migrates remaining
 * plaintext so a DB dump never contains live webhook URLs.
 *
 * Usage (loopback or matching stamped DATABASE_URL; otherwise BACKFILL_FORCE=1):
 *
 *   # Dry-run (default): list rows that would be sealed
 *   npx tsx scripts/backfill-slack-webhook-encryption.ts
 *
 *   # Apply
 *   npx tsx scripts/backfill-slack-webhook-encryption.ts --apply
 *
 * Requires SECRETS_ENCRYPTION_KEY (`openssl rand -base64 32`) matching the
 * key already used by the app (or the key you will deploy).
 *
 * Deploy step: set SECRETS_ENCRYPTION_KEY in every environment that writes
 * Slack integrations, deploy the app, then run this script once against
 * each database that may still hold pre-#502 plaintext rows.
 *
 * Do NOT run this against live production from a local shell without an
 * explicit ops runbook. Prefer a controlled job with BACKFILL_FORCE=1 after
 * verifying the key matches production.
 */

import { overriddenByDisposableStamp } from "@/lib/disposable-database-stamp";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
  openSecret,
  sealSecret,
  SECRET_AAD,
} from '../src/lib/secrets-encryption';
import {
  isProductionDatabaseHost,
  PRODUCTION_DATABASE_HOST_MARKER,
} from './database-env-guard.mjs';
import { isMainModule } from './lib/is-main.mjs';

/** Production Neon endpoint hostname fragment (same as seed guards). */
export const PRODUCTION_HOST_MARKER: string = PRODUCTION_DATABASE_HOST_MARKER;

export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  force: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && force !== '1';
}

export function assertNotProductionDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  force: string | undefined = process.env.BACKFILL_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code)
): void {
  if (isForbiddenProductionHost(databaseUrl, force)) {
    console.error(
      '\n🛑 Refusing backfill: DATABASE_URL is not proven disposable.\n' +
        '   Use a matching disposable stamp, or set BACKFILL_FORCE=1\n' +
        '   only after an explicit ops decision (key match verified).\n'
    );
    exitFn(1);
  }
}

export type SlackWebhookRow = {
  id: string;
  eventId: string;
  webhookUrl: string;
};

export type BackfillPlanItem =
  | { id: string; eventId: string; action: 'skip-already-sealed' }
  | { id: string; eventId: string; action: 'skip-empty' }
  | { id: string; eventId: string; action: 'seal'; sealed: string };

/**
 * Pure planner: decide which rows need sealing. Does not touch the DB.
 * Verifies that sealing then opening recovers the original plaintext.
 */
export function planSlackWebhookBackfill(
  rows: SlackWebhookRow[]
): BackfillPlanItem[] {
  return rows.map((row) => {
    if (!row.webhookUrl) {
      return { id: row.id, eventId: row.eventId, action: 'skip-empty' };
    }
    if (isEncryptedSecret(row.webhookUrl)) {
      return {
        id: row.id,
        eventId: row.eventId,
        action: 'skip-already-sealed',
      };
    }
    const sealed = sealSecret(row.webhookUrl, SECRET_AAD.SLACK_WEBHOOK_URL);
    if (!isEncryptedSecret(sealed)) {
      throw new Error(
        'SECRETS_ENCRYPTION_KEY is not configured; cannot seal webhook URLs'
      );
    }
    const opened = openSecret(sealed, SECRET_AAD.SLACK_WEBHOOK_URL);
    if (opened !== row.webhookUrl) {
      throw new Error(
        `Round-trip failed for SlackIntegration ${row.id}; aborting plan`
      );
    }
    return {
      id: row.id,
      eventId: row.eventId,
      action: 'seal',
      sealed,
    };
  });
}

export function summarizePlan(plan: BackfillPlanItem[]): {
  seal: number;
  skipAlreadySealed: number;
  skipEmpty: number;
} {
  let seal = 0;
  let skipAlreadySealed = 0;
  let skipEmpty = 0;
  for (const item of plan) {
    if (item.action === 'seal') seal += 1;
    else if (item.action === 'skip-already-sealed') skipAlreadySealed += 1;
    else skipEmpty += 1;
  }
  return { seal, skipAlreadySealed, skipEmpty };
}

function parseArgs(argv: string[]): { apply: boolean } {
  return { apply: argv.includes('--apply') };
}

export async function main(): Promise<void> {
  const { apply } = parseArgs(process.argv.slice(2));
  let client: ReturnType<typeof createPrismaClient> | undefined;
  try {
    if (
      isForbiddenProductionHost(process.env.DATABASE_URL, process.env.BACKFILL_FORCE) &&
      !(await overriddenByDisposableStamp(
        process.env.DATABASE_URL,
        () => (client ??= createPrismaClient()),
        console.log,
      ))
    ) {
      assertNotProductionDatabase();
      return;
    }

    if (!isSecretsEncryptionConfigured()) {
      console.error(
        'SECRETS_ENCRYPTION_KEY is not set or invalid. Generate with:\n' +
          '  openssl rand -base64 32\n' +
          'and export it before running this script.'
      );
      process.exit(1);
    }

    const prisma = client ??= createPrismaClient();
    const rows = await prisma.slackIntegration.findMany({
      select: { id: true, eventId: true, webhookUrl: true },
      orderBy: { createdAt: 'asc' },
    });

    const plan = planSlackWebhookBackfill(rows);
    const summary = summarizePlan(plan);

    console.log(
      `SlackIntegration rows: ${rows.length} total; ` +
        `${summary.seal} to seal; ` +
        `${summary.skipAlreadySealed} already sealed; ` +
        `${summary.skipEmpty} empty.`
    );

    if (!apply) {
      console.log(
        'Dry-run only. Re-run with --apply to write sealed values.\n' +
          'Sample seal targets (ids only):'
      );
      for (const item of plan.filter((p) => p.action === 'seal').slice(0, 20)) {
        console.log(`  - ${item.id} (event ${item.eventId})`);
      }
      return;
    }

    let updated = 0;
    for (const item of plan) {
      if (item.action !== 'seal') continue;
      await prisma.slackIntegration.update({
        where: { id: item.id },
        data: { webhookUrl: item.sealed },
      });
      updated += 1;
    }
    console.log(`Sealed ${updated} SlackIntegration.webhookUrl row(s).`);
  } finally {
    await client?.$disconnect();
  }
}

const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
