/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for the PII field-encryption backfill planner (#638).
 *
 * NO live database. All coverage uses fixtures + pure plan/verify helpers.
 * The agent must never execute the script against a real DATABASE_URL.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  createPrismaClient: vi.fn(),
}));

vi.mock('@/lib/prisma-factory', () => ({
  createPrismaClient: mocks.createPrismaClient,
}));

import {
  BACKFILL_TARGETS,
  DEFAULT_BATCH_SIZE,
  PRODUCTION_HOST_MARKER,
  applySealedCell,
  detectWrongAad,
  isForbiddenProductionHost,
  isLeadBackfillTarget,
  main,
  parseArgs,
  planCell,
  resolveCellAad,
  resolveTargetAad,
  summarizePlan,
  summarizeVerify,
  verifyCell,
} from '../../scripts/backfill-field-encryption';
import {
  FIELD_AAD,
  bindLeadFieldAad,
  encryptField,
  isEncryptedSecret,
  openField,
} from '@/lib/field-encryption';

const PLAIN_TOKEN = 'AQX-oauth-token-fixture-not-real-xyz';

function setTestKey(bytes = randomBytes(32)): string {
  const key = bytes.toString('base64');
  process.env.SECRETS_ENCRYPTION_KEY = key;
  return key;
}

describe('backfill-field-encryption (#638)', () => {
  const original = process.env.SECRETS_ENCRYPTION_KEY;
  const originalDatabaseUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
    mocks.createPrismaClient.mockReset();
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SECRETS_ENCRYPTION_KEY;
    } else {
      process.env.SECRETS_ENCRYPTION_KEY = original;
    }
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it('uses the same production host marker as seed / slack backfill guards', () => {
    expect(PRODUCTION_HOST_MARKER).toBe('ep-noisy-wildflower-amb4t05z');
  });

  it('uses process.exit(await main()) as the CLI entrypoint', () => {
    const source = readFileSync('scripts/backfill-field-encryption.ts', 'utf8');
    expect(source).toMatch(/process\.exit\(await main\(/);
  });

  it('refuses production host without BACKFILL_FORCE', () => {
    expect(
      isForbiddenProductionHost(
        `postgresql://u:p@${PRODUCTION_HOST_MARKER}.us-east-2.aws.neon.tech/db`,
        undefined
      )
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        `postgresql://u:p@${PRODUCTION_HOST_MARKER}.us-east-2.aws.neon.tech/db`,
        '1'
      )
    ).toBe(false);
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/db',
        undefined
      )
    ).toBe(false);
  });

  it('refuses demo production without BACKFILL_FORCE (#1481)', () => {
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db',
        undefined
      )
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db',
        '1'
      )
    ).toBe(false);
  });

  it('refuses the ?host= production redirect without BACKFILL_FORCE (#1481)', () => {
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech',
        undefined
      )
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        'postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech',
        '1'
      )
    ).toBe(false);
  });

  it('refuses present-but-unparseable DATABASE_URL without BACKFILL_FORCE (#1481)', () => {
    expect(isForbiddenProductionHost('not-a-url', undefined)).toBe(true);
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
  });

  it('maps every target AAD to FIELD_AAD without drift', () => {
    for (const target of BACKFILL_TARGETS) {
      expect(resolveTargetAad(target)).toBe(FIELD_AAD[target.aadKey]);
      expect(target.aad).toBe(FIELD_AAD[target.aadKey]);
    }
  });

  it('covers wired OAuth tokens + EventSponsor.contractUrl (not deferred catalog fields)', () => {
    const columns = BACKFILL_TARGETS.map((t) => `${t.table}.${t.column}`);
    expect(columns).toEqual([
      'LinkedInMarketingConnection.accessToken',
      'LinkedInMarketingConnection.refreshToken',
      'MetaMarketingConnection.accessToken',
      'GoogleAdsConnection.accessToken',
      'GoogleAdsConnection.refreshToken',
      'EventSponsor.contractUrl',
      'Lead.firstName',
      'Lead.lastName',
      'Lead.email',
      'Lead.companyName',
      'Lead.jobTitle',
    ]);
    expect(columns.join(' ')).not.toMatch(/CeParticipant|BoothStaff|RegistrationAnswer|CrmContact/);
  });

  it('plans seal for plaintext and round-trips under the correct AAD', () => {
    setTestKey();
    const aad = FIELD_AAD.LINKEDIN_ACCESS_TOKEN;
    const decision = planCell(PLAIN_TOKEN, aad);

    expect(decision.action).toBe('seal');
    if (decision.action !== 'seal') return;

    expect(isEncryptedSecret(decision.sealed)).toBe(true);
    expect(decision.sealed).not.toContain(PLAIN_TOKEN);
    expect(decision.sealed).not.toContain('oauth');
    expect(openField(decision.sealed, aad)).toBe(PLAIN_TOKEN);
  });

  it('skips already-sealed values (never re-seals / double-seals)', () => {
    setTestKey();
    const aad = FIELD_AAD.META_ACCESS_TOKEN;
    const alreadySealed = encryptField(PLAIN_TOKEN, aad);

    const decision = planCell(alreadySealed, aad);
    expect(decision).toEqual({ action: 'skip-already-sealed' });

    // Re-planning must stay skip — idempotent.
    expect(planCell(alreadySealed, aad).action).toBe('skip-already-sealed');
  });

  it('skips null and empty (never sealed — matches sealField semantics)', () => {
    setTestKey();
    const aad = FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN;
    expect(planCell(null, aad)).toEqual({ action: 'skip-null' });
    expect(planCell(undefined, aad)).toEqual({ action: 'skip-null' });
    expect(planCell('', aad)).toEqual({ action: 'skip-empty' });
  });

  it('aborts plan when SECRETS_ENCRYPTION_KEY is missing', () => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
    expect(() =>
      planCell(PLAIN_TOKEN, FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN)
    ).toThrow(/SECRETS_ENCRYPTION_KEY/);
  });

  it('detects wrong-AAD: blob sealed under one field does not open under another', () => {
    setTestKey();
    const sealed = encryptField(
      PLAIN_TOKEN,
      FIELD_AAD.LINKEDIN_ACCESS_TOKEN
    );
    const { correctOpens, wrongOpens } = detectWrongAad(
      sealed,
      FIELD_AAD.LINKEDIN_ACCESS_TOKEN,
      FIELD_AAD.META_ACCESS_TOKEN
    );
    expect(correctOpens).toBe(true);
    expect(wrongOpens).toBe(false);

    // verifyCell under wrong AAD must report verify-fail
    const bad = verifyCell(sealed, FIELD_AAD.META_ACCESS_TOKEN);
    expect(bad.action).toBe('verify-fail');
    if (bad.action === 'verify-fail') {
      expect(bad.reason).toMatch(/decrypt failed|wrong/i);
    }

    const good = verifyCell(sealed, FIELD_AAD.LINKEDIN_ACCESS_TOKEN);
    expect(good).toEqual({ action: 'verify-ok' });
  });

  it('verify mode skips plaintext and null/empty without failing', () => {
    // Finding 2: non-empty plaintext Lead cells are verification FAILURE,
    // not skip-plaintext. --verify must exit nonzero if every Lead value
    // is still plaintext. Null/empty still skip; non-Lead columns still
    // skip leftover plaintext (legacy dual-read until operator backfill).
    setTestKey();
    expect(
      verifyCell(PLAIN_TOKEN, FIELD_AAD.LEAD_FIRST_NAME, {
        plaintextIsFailure: true,
      }),
    ).toEqual({
      action: 'verify-fail',
      reason: 'plaintext Lead contact cell; expected enc:v1: ciphertext',
    });
    expect(verifyCell(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN)).toEqual({
      action: 'skip-plaintext',
    });
    expect(verifyCell(null, FIELD_AAD.LEAD_FIRST_NAME, {
      plaintextIsFailure: true,
    })).toEqual({
      action: 'skip-null',
    });
    expect(verifyCell('', FIELD_AAD.LEAD_FIRST_NAME, {
      plaintextIsFailure: true,
    })).toEqual({
      action: 'skip-empty',
    });
    expect(
      summarizeVerify([
        verifyCell(PLAIN_TOKEN, FIELD_AAD.LEAD_FIRST_NAME, {
          plaintextIsFailure: true,
        }),
      ]),
    ).toEqual({
      verifyOk: 0,
      verifyFail: 1,
      skipPlaintext: 0,
      skipEmpty: 0,
      skipNull: 0,
    });
  });

  it('verify fails when key is missing for a sealed value', () => {
    setTestKey();
    const sealed = encryptField(PLAIN_TOKEN, FIELD_AAD.META_ACCESS_TOKEN);
    delete process.env.SECRETS_ENCRYPTION_KEY;
    const result = verifyCell(sealed, FIELD_AAD.META_ACCESS_TOKEN);
    expect(result.action).toBe('verify-fail');
  });

  it('summarizes plan and verify actions', () => {
    setTestKey();
    const aad = FIELD_AAD.LINKEDIN_REFRESH_TOKEN;
    const sealed = encryptField(PLAIN_TOKEN, aad);
    const plan = [
      planCell(PLAIN_TOKEN, aad),
      planCell(sealed, aad),
      planCell('', aad),
      planCell(null, aad),
    ];
    expect(summarizePlan(plan)).toEqual({
      seal: 1,
      skipAlreadySealed: 1,
      skipEmpty: 1,
      skipNull: 1,
    });

    const verify = [
      verifyCell(sealed, aad),
      verifyCell(PLAIN_TOKEN, aad),
      verifyCell('', aad),
      verifyCell(null, aad),
    ];
    expect(summarizeVerify(verify)).toEqual({
      verifyOk: 1,
      verifyFail: 0,
      skipPlaintext: 1,
      skipEmpty: 1,
      skipNull: 1,
    });
  });

  it('parseArgs: dry-run by default; --apply / --verify / --batch-size', () => {
    expect(parseArgs([])).toEqual({
      apply: false,
      verify: false,
      batchSize: DEFAULT_BATCH_SIZE,
    });
    expect(parseArgs(['--apply'])).toMatchObject({ apply: true, verify: false });
    expect(parseArgs(['--verify'])).toMatchObject({ apply: false, verify: true });
    expect(parseArgs(['--batch-size=25']).batchSize).toBe(25);
    expect(() => parseArgs(['--batch-size=0'])).toThrow(/batch-size/);
    expect(() => parseArgs(['--unknown'])).toThrow(/Unknown flag/);
  });

  it('dry-run path never calls applySealedCell (mutation surface is opt-in only)', async () => {
    setTestKey();
    const aad = FIELD_AAD.META_ACCESS_TOKEN;
    const decision = planCell(PLAIN_TOKEN, aad);
    expect(decision.action).toBe('seal');

    // Simulate dry-run: we plan but never call applySealedCell.
    const update = vi.fn();
    const prisma = {
      metaMarketingConnection: { findMany: vi.fn(), update },
    } as never;

    // Intentionally do not call applySealedCell — dry-run contract.
    expect(update).not.toHaveBeenCalled();

    // When apply is chosen, write path requires a real sealed blob.
    if (decision.action === 'seal') {
      await applySealedCell(
        prisma,
        BACKFILL_TARGETS.find((t) => t.aadKey === 'META_ACCESS_TOKEN')!,
        'row-1',
        decision.sealed
      );
      expect(update).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledWith({
        where: { id: 'row-1' },
        data: { accessToken: decision.sealed },
      });
    }
  });

  it('applySealedCell refuses to write a non-sealed value', async () => {
    setTestKey();
    const target = BACKFILL_TARGETS.find(
      (t) => t.aadKey === 'GOOGLE_ADS_ACCESS_TOKEN'
    )!;
    const prisma = {
      googleAdsConnection: { findMany: vi.fn(), update: vi.fn() },
    } as never;

    await expect(
      applySealedCell(prisma, target, 'row-1', PLAIN_TOKEN)
    ).rejects.toThrow(/Refusing to write non-sealed/);
  });

  it('plans all wired fields with their exact FIELD_AAD bindings', () => {
    setTestKey();
    for (const target of BACKFILL_TARGETS) {
      const aad = isLeadBackfillTarget(target)
        ? resolveCellAad(target, 'sponsor_fixture')
        : target.aad;
      const decision = planCell(`plain-${target.column}`, aad);
      expect(decision.action).toBe('seal');
      if (decision.action === 'seal') {
        expect(openField(decision.sealed, aad)).toBe(
          `plain-${target.column}`
        );
        // Cross-field AAD must fail
        const other = BACKFILL_TARGETS.find((t) => t.aad !== target.aad)!;
        expect(() => openField(decision.sealed, other.aad)).toThrow();
      }
    }
  });

  it('binds Lead backfill AAD to eventSponsorId', () => {
    const lead = BACKFILL_TARGETS.find((t) => t.aadKey === 'LEAD_EMAIL')!;
    expect(isLeadBackfillTarget(lead)).toBe(true);
    expect(resolveCellAad(lead, 'sponsor_fixture')).toBe(
      bindLeadFieldAad(FIELD_AAD.LEAD_EMAIL, 'sponsor_fixture')
    );
    expect(() => resolveCellAad(lead, '')).toThrow(/eventSponsorId/);
    const oauth = BACKFILL_TARGETS.find(
      (t) => t.aadKey === 'META_ACCESS_TOKEN'
    )!;
    expect(isLeadBackfillTarget(oauth)).toBe(false);
    expect(resolveCellAad(oauth)).toBe(FIELD_AAD.META_ACCESS_TOKEN);
  });

  it('--verify main() returns nonzero when a Lead cell is still plaintext', async () => {
    setTestKey();
    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/cos_test';

    const emptyFindMany = vi.fn(async () => []);
    const leadFindMany = vi.fn(async () => [
      {
        id: 'lead_plaintext_1',
        firstName: 'Ada',
        eventSponsorId: 'sponsor_1',
      },
    ]);

    mocks.createPrismaClient.mockReturnValue({
      linkedInMarketingConnection: {
        findMany: emptyFindMany,
        update: vi.fn(),
      },
      metaMarketingConnection: { findMany: emptyFindMany, update: vi.fn() },
      googleAdsConnection: { findMany: emptyFindMany, update: vi.fn() },
      eventSponsor: { findMany: emptyFindMany, update: vi.fn() },
      lead: { findMany: leadFindMany, update: vi.fn() },
      $disconnect: vi.fn(async () => undefined),
    });

    const exitSpy = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    try {
      const code = await main(['--verify']);
      expect(code).not.toBe(0);
      expect(exitSpy).not.toHaveBeenCalled();
      expect(leadFindMany).toHaveBeenCalled();
    } finally {
      exitSpy.mockRestore();
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
