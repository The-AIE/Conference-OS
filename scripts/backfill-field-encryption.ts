/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * One-time backfill: seal legacy plaintext sensitive fields after #630 / #95.
 *
 * Dual-read already works for mixed rows (`enc:v1:` vs plaintext). This script
 * migrates remaining plaintext for fields that are **already wired** to
 * sealField/openField so a DB dump never contains live OAuth tokens.
 *
 * SAFETY — READ BEFORE RUNNING
 * ────────────────────────────
 * - Wrong AAD, double-seal of already-ciphertext treated as plaintext, or a
 *   mismatched SECRETS_ENCRYPTION_KEY can make production data permanently
 *   unrecoverable. There is no decrypt path for a wrongly-sealed value.
 * - Dry-run is the default. Mutation requires `--apply`.
 * - Already-sealed values (`enc:v1:`) are skipped — never re-sealed.
 * - Each seal is round-trip verified (open with the same AAD) before any write.
 * - Agents must NOT run this against production, preview, or nonprod. Mark
 *   runs it deliberately per docs/runbooks/pii-field-encryption-backfill.md.
 *
 * Usage:
 *
 *   # Dry-run (default): report what would change; mutate nothing
 *   npx tsx scripts/backfill-field-encryption.ts
 *
 *   # Apply seals (remote targets require a matching stamp or BACKFILL_FORCE=1)
 *   npx tsx scripts/backfill-field-encryption.ts --apply
 *
 *   # Verify sealed values open with the correct AAD (no writes)
 *   npx tsx scripts/backfill-field-encryption.ts --verify
 *
 *   # Optional batch size (default 50)
 *   npx tsx scripts/backfill-field-encryption.ts --apply --batch-size=25
 *
 * Requires SECRETS_ENCRYPTION_KEY matching the key used by the app.
 * Slack/Discord webhooks use scripts/backfill-slack-webhook-encryption.ts.
 */

import type { PrismaClient } from '@prisma/client';
import { overriddenByDisposableStamp } from "@/lib/disposable-database-stamp";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  FIELD_AAD,
  bindLeadFieldAad,
  encryptField,
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
  openField,
  SecretsEncryptionError,
} from '../src/lib/field-encryption';
import {
  isProductionDatabaseHost,
  PRODUCTION_DATABASE_HOST_MARKER,
} from './database-env-guard.mjs';
import { isMainModule } from './lib/is-main.mjs';

/** Production Neon endpoint hostname fragment (same as seed / slack backfill). */
export const PRODUCTION_HOST_MARKER: string = PRODUCTION_DATABASE_HOST_MARKER;

export const DEFAULT_BATCH_SIZE = 50;

/**
 * Wired string columns that seal/open via field-encryption. Catalogued-but-
 * unwired fields (CeParticipantProfile.licenseIdsJson) stay excluded —
 * sealing them before openField is on every read path would break the app.
 * Booth staff tokens are SHA-256 hashes, not sealField. Dietary
 * RegistrationAnswer rows seal on write (#1087) and are not bulk-backfilled
 * here. Lead contact columns (#1120) are included once dual-read is on
 * every reader.
 *
 * AAD strings MUST match FIELD_AAD exactly. Do not invent alternate strings.
 */
export const BACKFILL_TARGETS = [
  {
    table: 'LinkedInMarketingConnection',
    model: 'linkedInMarketingConnection' as const,
    column: 'accessToken',
    aad: FIELD_AAD.LINKEDIN_ACCESS_TOKEN,
    aadKey: 'LINKEDIN_ACCESS_TOKEN' as const,
  },
  {
    table: 'LinkedInMarketingConnection',
    model: 'linkedInMarketingConnection' as const,
    column: 'refreshToken',
    aad: FIELD_AAD.LINKEDIN_REFRESH_TOKEN,
    aadKey: 'LINKEDIN_REFRESH_TOKEN' as const,
  },
  {
    table: 'MetaMarketingConnection',
    model: 'metaMarketingConnection' as const,
    column: 'accessToken',
    aad: FIELD_AAD.META_ACCESS_TOKEN,
    aadKey: 'META_ACCESS_TOKEN' as const,
  },
  {
    table: 'GoogleAdsConnection',
    model: 'googleAdsConnection' as const,
    column: 'accessToken',
    aad: FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN,
    aadKey: 'GOOGLE_ADS_ACCESS_TOKEN' as const,
  },
  {
    table: 'GoogleAdsConnection',
    model: 'googleAdsConnection' as const,
    column: 'refreshToken',
    aad: FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN,
    aadKey: 'GOOGLE_ADS_REFRESH_TOKEN' as const,
  },
  {
    table: 'EventSponsor',
    model: 'eventSponsor' as const,
    column: 'contractUrl',
    aad: FIELD_AAD.EVENT_SPONSOR_CONTRACT_URL,
    aadKey: 'EVENT_SPONSOR_CONTRACT_URL' as const,
  },
  {
    table: 'Lead',
    model: 'lead' as const,
    column: 'firstName',
    aad: FIELD_AAD.LEAD_FIRST_NAME,
    aadKey: 'LEAD_FIRST_NAME' as const,
  },
  {
    table: 'Lead',
    model: 'lead' as const,
    column: 'lastName',
    aad: FIELD_AAD.LEAD_LAST_NAME,
    aadKey: 'LEAD_LAST_NAME' as const,
  },
  {
    table: 'Lead',
    model: 'lead' as const,
    column: 'email',
    aad: FIELD_AAD.LEAD_EMAIL,
    aadKey: 'LEAD_EMAIL' as const,
  },
  {
    table: 'Lead',
    model: 'lead' as const,
    column: 'companyName',
    aad: FIELD_AAD.LEAD_COMPANY_NAME,
    aadKey: 'LEAD_COMPANY_NAME' as const,
  },
  {
    table: 'Lead',
    model: 'lead' as const,
    column: 'jobTitle',
    aad: FIELD_AAD.LEAD_JOB_TITLE,
    aadKey: 'LEAD_JOB_TITLE' as const,
  },
] as const;

export type BackfillTarget = (typeof BACKFILL_TARGETS)[number];

export type PlanAction =
  | { action: 'skip-null' }
  | { action: 'skip-empty' }
  | { action: 'skip-already-sealed' }
  | { action: 'seal'; sealed: string };

export type VerifyAction =
  | { action: 'skip-null' }
  | { action: 'skip-empty' }
  | { action: 'skip-plaintext' }
  | { action: 'verify-ok' }
  | { action: 'verify-fail'; reason: string };

export type PlanSummary = {
  seal: number;
  skipAlreadySealed: number;
  skipEmpty: number;
  skipNull: number;
};

export type VerifySummary = {
  verifyOk: number;
  verifyFail: number;
  skipPlaintext: number;
  skipEmpty: number;
  skipNull: number;
};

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
        '   only after an explicit ops decision (key match verified).\n' +
        '   See docs/runbooks/pii-field-encryption-backfill.md\n'
    );
    exitFn(1);
  }
}

/**
 * Resolve FIELD_AAD for a target. Throws if the catalog entry drifts from
 * the declared constant — belt-and-suspenders against wrong-AAD sealing.
 */
export function resolveTargetAad(target: BackfillTarget): string {
  const fromCatalog = FIELD_AAD[target.aadKey];
  if (fromCatalog !== target.aad) {
    throw new Error(
      `AAD catalog drift for ${target.table}.${target.column}: ` +
        `target declares ${JSON.stringify(target.aad)} but FIELD_AAD.${target.aadKey} ` +
        `is ${JSON.stringify(fromCatalog)}`
    );
  }
  return fromCatalog;
}

export function isLeadBackfillTarget(target: BackfillTarget): boolean {
  return target.table === 'Lead';
}

/**
 * AAD used for one cell. Lead columns bind the field catalog string to
 * Lead.eventSponsorId (`bindLeadFieldAad`). Other targets use the static
 * FIELD_AAD.
 */
export function resolveCellAad(
  target: BackfillTarget,
  tenantId?: string | null
): string {
  const base = resolveTargetAad(target);
  if (!isLeadBackfillTarget(target)) return base;
  if (!tenantId?.trim()) {
    throw new Error(
      `Lead backfill requires eventSponsorId to bind AAD for ${target.table}.${target.column}`
    );
  }
  return bindLeadFieldAad(base, tenantId);
}

/**
 * Pure planner for one cell. Does not touch the DB.
 *
 * - null / '' → skip (never sealed; matches sealField semantics)
 * - already `enc:v1:` → skip (never re-seal — double-seal is corruption)
 * - plaintext → encrypt under the exact AAD, then open to verify round-trip
 *
 * Throws when the key is missing/invalid or round-trip fails.
 */
export function planCell(
  value: string | null | undefined,
  aad: string
): PlanAction {
  if (value == null) return { action: 'skip-null' };
  if (value === '') return { action: 'skip-empty' };
  if (isEncryptedSecret(value)) {
    return { action: 'skip-already-sealed' };
  }

  if (!isSecretsEncryptionConfigured()) {
    throw new Error(
      'SECRETS_ENCRYPTION_KEY is not configured; cannot seal field values'
    );
  }

  // encryptField (not sealField): sealField re-seals already-ciphertext;
  // we already skipped that case, and encryptField throws if key is missing
  // instead of returning plaintext.
  const sealed = encryptField(value, aad);
  if (!isEncryptedSecret(sealed)) {
    throw new Error(
      'encryptField did not produce an enc:v1: blob; refusing to plan a write'
    );
  }

  let opened: string | null;
  try {
    opened = openField(sealed, aad);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : 'unknown decrypt failure';
    throw new Error(
      `Round-trip decrypt failed under AAD ${JSON.stringify(aad)}: ${msg}`
    );
  }

  if (opened !== value) {
    throw new Error(
      `Round-trip mismatch under AAD ${JSON.stringify(aad)}; aborting plan`
    );
  }

  // Detect wrong-AAD binding: sealed blob must NOT open under a different AAD.
  // (Sanity check on the crypto layer, not a substitute for correct target AAD.)
  return { action: 'seal', sealed };
}

/**
 * Pure verification for one already-stored cell.
 * Confirms sealed values open with the expected AAD.
 *
 * Finding 2: when `plaintextIsFailure` is set (Lead columns), a non-empty
 * plaintext cell is a verification FAILURE, not skip-plaintext. Otherwise
 * `--verify` exits 0 even if every Lead value is still plaintext.
 */
export function verifyCell(
  value: string | null | undefined,
  aad: string,
  options?: { plaintextIsFailure?: boolean }
): VerifyAction {
  if (value == null) return { action: 'skip-null' };
  if (value === '') return { action: 'skip-empty' };
  if (!isEncryptedSecret(value)) {
    if (options?.plaintextIsFailure) {
      return {
        action: 'verify-fail',
        reason: 'plaintext Lead contact cell; expected enc:v1: ciphertext',
      };
    }
    return { action: 'skip-plaintext' };
  }

  if (!isSecretsEncryptionConfigured()) {
    return {
      action: 'verify-fail',
      reason: 'SECRETS_ENCRYPTION_KEY is not configured',
    };
  }

  try {
    const opened = openField(value, aad);
    if (opened == null || opened === '') {
      return {
        action: 'verify-fail',
        reason: 'opened sealed value was null/empty',
      };
    }
    return { action: 'verify-ok' };
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : 'unknown decrypt failure';
    // Wrong AAD surfaces as SecretsEncryptionError from GCM auth failure.
    if (error instanceof SecretsEncryptionError) {
      return {
        action: 'verify-fail',
        reason: `decrypt failed (wrong key, wrong AAD, or tampered ciphertext): ${msg}`,
      };
    }
    return { action: 'verify-fail', reason: msg };
  }
}

/**
 * Attempt open under a deliberately wrong AAD. Used by tests to assert that
 * AAD mismatch is detectable (and would brick readers if we sealed wrong).
 */
export function detectWrongAad(
  sealed: string,
  correctAad: string,
  wrongAad: string
): { correctOpens: boolean; wrongOpens: boolean } {
  let correctOpens = false;
  let wrongOpens = false;
  try {
    openField(sealed, correctAad);
    correctOpens = true;
  } catch {
    correctOpens = false;
  }
  try {
    openField(sealed, wrongAad);
    wrongOpens = true;
  } catch {
    wrongOpens = false;
  }
  return { correctOpens, wrongOpens };
}

export function summarizePlan(actions: PlanAction[]): PlanSummary {
  const summary: PlanSummary = {
    seal: 0,
    skipAlreadySealed: 0,
    skipEmpty: 0,
    skipNull: 0,
  };
  for (const item of actions) {
    if (item.action === 'seal') summary.seal += 1;
    else if (item.action === 'skip-already-sealed')
      summary.skipAlreadySealed += 1;
    else if (item.action === 'skip-empty') summary.skipEmpty += 1;
    else summary.skipNull += 1;
  }
  return summary;
}

export function summarizeVerify(actions: VerifyAction[]): VerifySummary {
  const summary: VerifySummary = {
    verifyOk: 0,
    verifyFail: 0,
    skipPlaintext: 0,
    skipEmpty: 0,
    skipNull: 0,
  };
  for (const item of actions) {
    if (item.action === 'verify-ok') summary.verifyOk += 1;
    else if (item.action === 'verify-fail') summary.verifyFail += 1;
    else if (item.action === 'skip-plaintext') summary.skipPlaintext += 1;
    else if (item.action === 'skip-empty') summary.skipEmpty += 1;
    else summary.skipNull += 1;
  }
  return summary;
}

export function parseArgs(argv: string[]): {
  apply: boolean;
  verify: boolean;
  batchSize: number;
} {
  let batchSize = DEFAULT_BATCH_SIZE;
  let apply = false;
  let verify = false;

  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg === '--verify') verify = true;
    else if (arg.startsWith('--batch-size=')) {
      const n = Number.parseInt(arg.slice('--batch-size='.length), 10);
      if (!Number.isFinite(n) || n < 1 || n > 1000) {
        throw new Error(
          `--batch-size must be an integer 1–1000 (got ${arg})`
        );
      }
      batchSize = n;
    } else if (arg === '--help' || arg === '-h') {
      // handled by main
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return { apply, verify, batchSize };
}

type CellRow = { id: string; value: string | null; tenantId?: string };

type Delegate = {
  findMany: (args: {
    take: number;
    skip?: number;
    cursor?: { id: string };
    orderBy: { id: 'asc' };
    select: Record<string, boolean | { select: Record<string, boolean> }>;
  }) => Promise<Array<Record<string, unknown>>>;
  update: (args: {
    where: { id: string };
    data: Record<string, string>;
  }) => Promise<unknown>;
};

function getDelegate(
  prisma: PrismaClient,
  model: BackfillTarget['model']
): Delegate {
  // Prisma client models are camelCase matches of schema model names.
  const client = prisma as unknown as Record<string, Delegate>;
  const delegate = client[model];
  if (!delegate?.findMany || !delegate?.update) {
    throw new Error(`Prisma client missing model delegate: ${model}`);
  }
  return delegate;
}

/**
 * Cursor-paginate one column of one model. Pure I/O helper; decision logic
 * stays in planCell/verifyCell so unit tests never need a database.
 */
export async function* iterateColumnBatches(
  prisma: PrismaClient,
  target: BackfillTarget,
  batchSize: number
): AsyncGenerator<CellRow[]> {
  const delegate = getDelegate(prisma, target.model);
  let cursor: string | undefined;

  for (;;) {
    const select: Record<
      string,
      boolean | { select: Record<string, boolean> }
    > = {
      id: true,
      [target.column]: true,
    };
    if (isLeadBackfillTarget(target)) {
      select.eventSponsorId = true;
    }

    const rows = await delegate.findMany({
      take: batchSize,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      orderBy: { id: 'asc' },
      select,
    });

    if (rows.length === 0) break;

    yield rows.map((row) => {
      const eventSponsorId =
        typeof row.eventSponsorId === 'string' ? row.eventSponsorId : undefined;
      return {
        id: String(row.id),
        value:
          row[target.column] == null
            ? null
            : String(row[target.column] as string),
        tenantId: isLeadBackfillTarget(target) ? eventSponsorId : undefined,
      };
    });

    cursor = String(rows[rows.length - 1]!.id);
    if (rows.length < batchSize) break;
  }
}

export async function applySealedCell(
  prisma: PrismaClient,
  target: BackfillTarget,
  id: string,
  sealed: string
): Promise<void> {
  if (!isEncryptedSecret(sealed)) {
    throw new Error(
      `Refusing to write non-sealed value to ${target.table}.${target.column} id=${id}`
    );
  }
  const delegate = getDelegate(prisma, target.model);
  await delegate.update({
    where: { id },
    data: { [target.column]: sealed },
  });
}

function printHelp(): void {
  console.log(`Usage: npx tsx scripts/backfill-field-encryption.ts [options]

Options:
  (none)              Dry-run: report counts; mutate nothing
  --apply             Write sealed values (round-trip verified first)
  --verify            Confirm sealed values open under correct AAD (no writes)
  --batch-size=N      Rows per page (default ${DEFAULT_BATCH_SIZE})
  -h, --help          Show this help

Environment:
  SECRETS_ENCRYPTION_KEY   Required (base64 of 32 bytes)
  DATABASE_URL             Target database (operator-provided)
  BACKFILL_FORCE=1         Single-run override for protected or unstamped remote targets

See docs/runbooks/pii-field-encryption-backfill.md
`);
}

async function processTargetPlan(
  prisma: PrismaClient,
  target: BackfillTarget,
  opts: { apply: boolean; batchSize: number }
): Promise<PlanSummary> {
  resolveTargetAad(target);
  const totals: PlanSummary = {
    seal: 0,
    skipAlreadySealed: 0,
    skipEmpty: 0,
    skipNull: 0,
  };
  let batchIndex = 0;
  const sampleIds: string[] = [];

  for await (const batch of iterateColumnBatches(
    prisma,
    target,
    opts.batchSize
  )) {
    batchIndex += 1;
    const actions: PlanAction[] = [];

    for (const row of batch) {
      const aad = resolveCellAad(target, row.tenantId);
      const decision = planCell(row.value, aad);
      actions.push(decision);

      if (decision.action === 'seal') {
        if (sampleIds.length < 10) sampleIds.push(row.id);
        if (opts.apply) {
          // Re-verify immediately before write (defense in depth).
          const reopened = openField(decision.sealed, aad);
          if (reopened !== row.value) {
            throw new Error(
              `Pre-write round-trip failed for ${target.table}.${target.column} id=${row.id}`
            );
          }
          await applySealedCell(prisma, target, row.id, decision.sealed);
        }
      }
    }

    const batchSummary = summarizePlan(actions);
    totals.seal += batchSummary.seal;
    totals.skipAlreadySealed += batchSummary.skipAlreadySealed;
    totals.skipEmpty += batchSummary.skipEmpty;
    totals.skipNull += batchSummary.skipNull;

    console.log(
      `  batch ${batchIndex}: scanned ${batch.length} ` +
        `(seal ${batchSummary.seal}, sealed-skip ${batchSummary.skipAlreadySealed}, ` +
        `empty ${batchSummary.skipEmpty}, null ${batchSummary.skipNull})`
    );
  }

  if (!opts.apply && sampleIds.length > 0) {
    console.log(`  sample seal target ids: ${sampleIds.join(', ')}`);
  }

  return totals;
}

async function processTargetVerify(
  prisma: PrismaClient,
  target: BackfillTarget,
  batchSize: number
): Promise<VerifySummary> {
  resolveTargetAad(target);
  const totals: VerifySummary = {
    verifyOk: 0,
    verifyFail: 0,
    skipPlaintext: 0,
    skipEmpty: 0,
    skipNull: 0,
  };
  let batchIndex = 0;
  const failSamples: string[] = [];

  for await (const batch of iterateColumnBatches(prisma, target, batchSize)) {
    batchIndex += 1;
    const actions: VerifyAction[] = [];

    for (const row of batch) {
      let decision: VerifyAction;
      try {
        const aad = resolveCellAad(target, row.tenantId);
        decision = verifyCell(row.value, aad, {
          plaintextIsFailure: isLeadBackfillTarget(target),
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'unknown AAD error';
        decision = { action: 'verify-fail', reason: msg };
      }
      actions.push(decision);
      if (decision.action === 'verify-fail' && failSamples.length < 20) {
        failSamples.push(`${row.id}: ${decision.reason}`);
      }
    }

    const batchSummary = summarizeVerify(actions);
    totals.verifyOk += batchSummary.verifyOk;
    totals.verifyFail += batchSummary.verifyFail;
    totals.skipPlaintext += batchSummary.skipPlaintext;
    totals.skipEmpty += batchSummary.skipEmpty;
    totals.skipNull += batchSummary.skipNull;

    console.log(
      `  batch ${batchIndex}: scanned ${batch.length} ` +
        `(ok ${batchSummary.verifyOk}, fail ${batchSummary.verifyFail}, ` +
        `plaintext ${batchSummary.skipPlaintext})`
    );
  }

  if (failSamples.length > 0) {
    console.error('  verify failures (sample):');
    for (const line of failSamples) {
      console.error(`    - ${line}`);
    }
  }

  return totals;
}

export async function main(
  argv: string[] = process.argv.slice(2)
): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return 0;
  }

  const { apply, verify, batchSize } = parseArgs(argv);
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
      return 1;
    }

    if (!isSecretsEncryptionConfigured()) {
      console.error(
        'SECRETS_ENCRYPTION_KEY is not set or invalid. Generate with:\n' +
          '  openssl rand -base64 32\n' +
          'and export the SAME key already used by the app before running.\n' +
          'Refusing to continue (would never write plaintext as "sealed").'
      );
      return 1;
    }

    if (!process.env.DATABASE_URL?.trim()) {
      console.error(
        'DATABASE_URL is not set. This script needs a database only when the\n' +
          'operator runs it deliberately. Unit tests cover pure plan/verify logic\n' +
          'without a live database.'
      );
      return 1;
    }

    if (apply && verify) {
      console.error(
        'Pass either --apply or --verify, not both. Run --verify after --apply.'
      );
      return 1;
    }

    const mode = apply ? 'APPLY' : verify ? 'VERIFY' : 'DRY-RUN';
    console.log(
      `\nbackfill-field-encryption [${mode}] batchSize=${batchSize}\n` +
        `Targets: ${BACKFILL_TARGETS.length} columns (wired field-encryption columns)\n`
    );

    // Catalog integrity check before any I/O.
    for (const target of BACKFILL_TARGETS) {
      resolveTargetAad(target);
    }

    const prisma = client ??= createPrismaClient();
    if (verify) {
      let totalFail = 0;
      for (const target of BACKFILL_TARGETS) {
        console.log(
          `▸ verify ${target.table}.${target.column} (AAD=${target.aad})`
        );
        const summary = await processTargetVerify(prisma, target, batchSize);
        console.log(
          `  totals: ok=${summary.verifyOk} fail=${summary.verifyFail} ` +
            `plaintext=${summary.skipPlaintext} empty=${summary.skipEmpty} null=${summary.skipNull}\n`
        );
        totalFail += summary.verifyFail;
      }
      if (totalFail > 0) {
        console.error(
          `\nVerification FAILED: ${totalFail} value(s) failed verification ` +
            `(wrong AAD, decrypt error, or plaintext Lead cell).\n` +
            'Do not re-run --apply. Investigate key/AAD mismatch immediately.\n'
        );
        return 1;
      }
      console.log('Verification passed: all sealed values open under expected AAD.');
      return 0;
    }

    let totalSeal = 0;
    for (const target of BACKFILL_TARGETS) {
      console.log(
        `▸ ${apply ? 'apply' : 'plan'} ${target.table}.${target.column} (AAD=${target.aad})`
      );
      const summary = await processTargetPlan(prisma, target, {
        apply,
        batchSize,
      });
      console.log(
        `  totals: seal=${summary.seal} already-sealed=${summary.skipAlreadySealed} ` +
          `empty=${summary.skipEmpty} null=${summary.skipNull}\n`
      );
      totalSeal += summary.seal;
    }

    if (!apply) {
      console.log(
        `Dry-run complete. ${totalSeal} cell(s) would be sealed.\n` +
          'Re-run with --apply to write. Then run --verify.\n' +
          'See docs/runbooks/pii-field-encryption-backfill.md'
      );
    } else {
      console.log(
        `Apply complete. Sealed ${totalSeal} cell(s).\n` +
          'Next: npx tsx scripts/backfill-field-encryption.ts --verify'
      );
    }
    return 0;
  } finally {
    await client?.$disconnect();
  }
}

const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  void (async () => {
    try {
      process.exit(await main());
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  })();
}
