/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import childProcess from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest'; import template from '../../config/install-database-map.json'; import { identifiers as example } from '../fixtures/operator-identifiers.mjs'; import { resendConfigCases } from '../fixtures/resend-config'; import { resolveOperatorIdentifiers } from '../../scripts/lib/operator-identifiers.mjs'; import { isResendConfigured, sendEmail } from '@/lib/resend'; const delivery = vi.hoisted(() => ({ send: vi.fn() })); vi.mock('resend', () => ({ Resend: class { emails = { send: delivery.send }; } })); vi.mock('@/lib/resend-rate-limit', () => ({ waitForResendSendSlot: vi.fn() })); afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const repoRoot = path.resolve(__dirname, '../..');
// Most tests launch the doctor through tsx (about 0.7s per launch on an idle
// CPU), and some launch it several times.
vi.setConfig({ testTimeout: 30_000 });

function runDoctorResult(
  args: string[],
  keys: Record<string, string | undefined>,
) {
  const result = childProcess.spawnSync(
    process.execPath,
    ['--import', 'tsx', 'scripts/bootstrap.ts', ...args],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        CONFERENCEOS_DATABASE_IDENTIFIERS: process.env.CONFERENCEOS_DATABASE_IDENTIFIERS,
        NODE_ENV: 'test',
        PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR,
        ...keys,
      },
      timeout: 20_000,
    },
  );

  expect(result.error).toBeUndefined();
  return result;
}

function runDoctor(
  args: string[],
  keys: Record<string, string | undefined>,
): string {
  const result = runDoctorResult(args, keys);
  return `${result.stdout}${result.stderr}`;
}

function expectStatus(output: string, key: string, status: string) {
  const row = output.split('\n').find((line) => line.includes(key));
  expect(row, `missing doctor row for ${key}`).toBeDefined();
  expect(row?.trimStart().startsWith(status)).toBe(true);
}

const liveKeys = {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_live_unit_value',
  CLERK_SECRET_KEY: 'sk_live_unit_value',
  STRIPE_SECRET_KEY: 'sk_live_unit_value',
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_unit_value',
};

describe('bootstrap production key validation', () => {
  it('accepts live Clerk and Stripe key prefixes in production mode', () => {
    const output = runDoctor(['--prod'], liveKeys);

    expectStatus(output, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '✓');
    expectStatus(output, 'CLERK_SECRET_KEY', '✓');
    expectStatus(output, 'STRIPE_SECRET_KEY', '✓');
    expectStatus(output, 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', '✓');
  });

  it.each([
    ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'pk_test_unit_value', 'pk_live_'],
    ['CLERK_SECRET_KEY', 'sk_test_unit_value', 'sk_live_'],
    ['STRIPE_SECRET_KEY', 'sk_test_unit_value', 'sk_live_'],
    ['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_unit_value', 'pk_live_'],
    ['STRIPE_SECRET_KEY', 'rk_live_unit_value', 'sk_live_'],
    ['STRIPE_SECRET_KEY', 'sk_other_unit_value', 'sk_live_'],
  ])('rejects non-live %s in production mode', (key, value, prefix) => {
    const output = runDoctor(['--prod'], {
      ...liveKeys,
      [key]: value,
    });

    expectStatus(output, key, '✗ INVALID');
    expect(output).toContain(`production key must start with ${prefix}`);
  });

  it.each([
    ['--prod beats --staging', ['--prod', '--staging'], {}],
    [
      'VERCEL_ENV=production beats staging app mode',
      ['--staging'],
      { VERCEL_ENV: 'production', NEXT_PUBLIC_APP_ENV: 'staging' },
    ],
    [
      'production app mode beats --staging',
      ['--staging'],
      { NEXT_PUBLIC_APP_ENV: 'production' },
    ],
  ])('%s', (_label, args, environment) => {
    const output = runDoctor(args, {
      ...environment,
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value',
      CLERK_SECRET_KEY: 'sk_test_unit_value',
      STRIPE_SECRET_KEY: 'sk_test_unit_value',
    });

    expect(output).toContain('mode: PRODUCTION');
    expectStatus(output, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '✗ INVALID');
    expectStatus(output, 'CLERK_SECRET_KEY', '✗ INVALID');
    expectStatus(output, 'STRIPE_SECRET_KEY', '✗ INVALID');
  });

  it('rejects a short data-subject erasure key and accepts a 32-byte or 64-hex key', async () => {
    const launches = vi.spyOn(childProcess, 'spawnSync'); for (const key of Object.keys(process.env)) vi.stubEnv(key, undefined); vi.stubEnv('NEXT_PUBLIC_APP_ENV', 'production'); const { main } = await import('../../scripts/bootstrap'); const log = vi.spyOn(console, 'log').mockImplementation(() => {}); const doctor = async (key?: string) => {
      vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', key); log.mockClear(); expect(await main()).toBe(1); const output = log.mock.calls.flat().join('\n'); expect(output).toContain('mode: PRODUCTION'); expectStatus(output, 'SECRETS_ENCRYPTION_KEY', '✗ MISSING'); for (const value of ['abc', 'ab'.repeat(32), 'k'.repeat(32)]) expect(output).not.toContain(value); return output;
    }; const short = await doctor('abc');
    expectStatus(short, 'DATA_SUBJECT_ERASURE_KEY', '✗ INVALID');
    expect(short).toContain('shorter than 32 bytes');

    const paddedShort = await doctor('  abc  ');
    expectStatus(paddedShort, 'DATA_SUBJECT_ERASURE_KEY', '✗ INVALID');

    const unset = await doctor();
    expectStatus(unset, 'DATA_SUBJECT_ERASURE_KEY', '○ unset');
    expect(unset).toContain('REQUIRED for erasure and export; unset or invalid means both fail closed before writing');
    expect(unset).toContain('Data-subject erasure and export');

    const hex = 'ab'.repeat(32);
    const hexOut = await doctor(`  ${hex}  `);
    expectStatus(hexOut, 'DATA_SUBJECT_ERASURE_KEY', '✓');

    const bytes = await doctor('k'.repeat(32));
    expectStatus(bytes, 'DATA_SUBJECT_ERASURE_KEY', '✓');
    expect(launches).toHaveBeenCalledTimes(0);
  });

  it('rejects a 32-hex erasure key as only 16 decoded bytes', () => {
    const shortHex = runDoctor([], { DATA_SUBJECT_ERASURE_KEY: 'ab'.repeat(16) });
    expectStatus(shortHex, 'DATA_SUBJECT_ERASURE_KEY', '✗ INVALID');
    expect(shortHex).toContain('decoded hex');
  });

  it('counts an erasure-key placeholder as a hard failure', () => {
    const baseline = runDoctor([], {});
    const placeholder = runDoctorResult([], { DATA_SUBJECT_ERASURE_KEY: 'abcxxx' });
    const output = `${placeholder.stdout}${placeholder.stderr}`;
    expectStatus(output, 'DATA_SUBJECT_ERASURE_KEY', '✗ PLACEHOLDER');
    const count = (text: string) => Number(/NOT READY — (\d+)/.exec(text)?.[1]);
    expect(count(output)).toBe(count(baseline) + 1);
    expect(placeholder.status).toBe(1);
  });

  it('preserves test-key acceptance outside production', () => {
    const output = runDoctor(['--staging'], {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value',
      CLERK_SECRET_KEY: 'sk_test_unit_value',
      STRIPE_SECRET_KEY: 'sk_test_unit_value',
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_unit_value',
    });

    expectStatus(output, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '✓');
    expectStatus(output, 'CLERK_SECRET_KEY', '✓');
    expectStatus(output, 'STRIPE_SECRET_KEY', '✓');
    expectStatus(output, 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', '✓');
  });

  it.each([
    [
      'staging flag',
      ['--staging'],
      {
        STRIPE_SECRET_KEY: 'sk_live_unit_value',
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_unit_value',
      },
    ],
    [
      'APP_ENV development',
      [],
      {
        NEXT_PUBLIC_APP_ENV: 'development',
        STRIPE_SECRET_KEY: 'sk_live_unit_value',
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_unit_value',
      },
    ],
    [
      'APP_ENV beta',
      [],
      {
        NEXT_PUBLIC_APP_ENV: 'beta',
        STRIPE_SECRET_KEY: 'sk_live_unit_value',
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_unit_value',
      },
    ],
  ])(
    'rejects live Stripe keys outside production (%s)',
    (_label, args, environment) => {
      const output = runDoctor(args, environment);

      expect(output).not.toContain('mode: PRODUCTION');
      expectStatus(output, 'STRIPE_SECRET_KEY', '✗ INVALID');
      expectStatus(output, 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', '✗ INVALID');
      expect(output).toContain(
        'non-production must not use live Stripe keys (sk_live_); use sk_test_',
      );
      expect(output).toContain(
        'non-production must not use live Stripe keys (pk_live_); use pk_test_',
      );
    },
  );

  it('reports the fail-closed behavior when Clerk is unconfigured', () => {
    const output = runDoctor([], {});

    expect(output).toContain(
      'Clerk not fully configured → protected routes fail closed to /setup-required',
    );
    expect(output).not.toContain('all admin pages are open to everyone');
  });

  it.each([
    [
      'the secret key is missing',
      { NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value' },
    ],
    [
      'the publishable key is missing',
      { CLERK_SECRET_KEY: 'sk_test_unit_value' },
    ],
  ])('reports fail-closed behavior when %s', (_label, keys) => {
    const output = runDoctor([], keys);

    expect(output).toContain('Clerk not fully configured');
  });

  it.each([
    [
      'the publishable key has an invalid prefix',
      {
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'invalid_key',
        CLERK_SECRET_KEY: 'sk_test_unit_value',
      },
    ],
    [
      'the secret key has an invalid prefix',
      {
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value',
        CLERK_SECRET_KEY: 'invalid_key',
      },
    ],
  ])('reports fail-closed behavior when %s', (_label, keys) => {
    const output = runDoctor([], keys);

    expect(output).toContain('Clerk not fully configured');
  });

  it('fails off Vercel when NEXT_PUBLIC_APP_URL is missing', () => {
    const result = runDoctorResult([], {});
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expectStatus(output, 'NEXT_PUBLIC_APP_URL', '✗ MISSING');
    expect(output).toContain('NOT READY');
  });

  it('treats NEXT_PUBLIC_APP_URL as satisfied on a Vercel preview that has VERCEL_PROJECT_PRODUCTION_URL', () => {
    const output = runDoctor([], {
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_PROJECT_PRODUCTION_URL: 'conference-os.vercel.app',
    });

    expectStatus(output, 'NEXT_PUBLIC_APP_URL', '✓');
    expect(output).toContain(
      'Satisfied by VERCEL_PROJECT_PRODUCTION_URL because VERCEL=1.',
    );
    expect(output).toContain(
      'An explicit NEXT_PUBLIC_APP_URL is still preferred for custom domains.',
    );
  });

  it('reports NEXT_PUBLIC_APP_URL missing on a Vercel preview that has only VERCEL_URL', () => {
    const result = runDoctorResult([], {
      VERCEL: '1',
      VERCEL_ENV: 'preview',
      VERCEL_URL: 'feat-2445.vercel.app',
      DATABASE_URL:
        'postgresql://app:local@127.0.0.1:1/conference?sslmode=require&connect_timeout=1',
    });
    const output = `${result.stdout}${result.stderr}`;

    expectStatus(output, 'NEXT_PUBLIC_APP_URL', '✗ MISSING');
    expectStatus(output, 'DATABASE_URL', '✓');
    expect(result.status).toBe(1);
    expect(output).toContain('NOT READY');
  });

  it('does not warn when both Clerk keys are valid for the mode', () => {
    const output = runDoctor([], {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value',
      CLERK_SECRET_KEY: 'sk_test_unit_value',
    });

    expect(output).not.toContain('Clerk not fully configured');
  });
});

describe('bootstrap trusted proxy configuration (#533)', () => {
  it.each(['0', '1', '2'])('accepts an exact trusted hop count %s', (value) => {
    expectStatus(runDoctor([], { TRUSTED_PROXY_HOPS: value }), 'TRUSTED_PROXY_HOPS', '✓');
  });
  it.each(['-1', '1.5', 'abc', '01', '99999999999999999'])('reports invalid trusted hop count %s', (value) => {
    const output = runDoctor([], { TRUSTED_PROXY_HOPS: value });
    expectStatus(output, 'TRUSTED_PROXY_HOPS', '△ check');
    expect(output).toContain('must be a nonnegative safe integer');
  });
});
it('keeps doctor deployment mode separate from secret requirements (#534)', () => {
  const preview = { NODE_ENV: 'production', VERCEL_ENV: 'preview' };
  expect(runDoctor([], preview)).not.toContain('mode: PRODUCTION');
  expectStatus(runDoctor([], preview), 'Shared capability signing', '✗ MISSING');
  const selfHosted = runDoctor([], { NODE_ENV: 'production' });
  expect(selfHosted).toContain('mode: development');
  expectStatus(selfHosted, 'SECRETS_ENCRYPTION_KEY', '✗ MISSING');
  expectStatus(selfHosted, 'Shared capability signing', '✗ MISSING');
  expect(runDoctor([], { ...preview, NEXT_PUBLIC_APP_ENV: 'production' })).toContain('mode: PRODUCTION');
  expect(runDoctor(['--prod'], preview)).toContain('mode: PRODUCTION');
});
it('keeps staging and test provider keys in a production Node runtime (#534)', () => {
  const output = runDoctor([], { NODE_ENV: 'production', NEXT_PUBLIC_APP_ENV: 'staging',
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value', CLERK_SECRET_KEY: 'sk_test_unit_value',
    STRIPE_SECRET_KEY: 'sk_test_unit_value', NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_unit_value' });
  expect(output).toContain('mode: STAGING');
  for (const key of ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY', 'STRIPE_SECRET_KEY', 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY']) expectStatus(output, key, '✓');
  expectStatus(output, 'SECRETS_ENCRYPTION_KEY', '✗ MISSING');
  expectStatus(output, 'NEXTAUTH_SECRET', '○ unset');
  const live = runDoctor([], { NODE_ENV: 'production', NEXT_PUBLIC_APP_ENV: 'staging', ...liveKeys });
  expectStatus(live, 'STRIPE_SECRET_KEY', '✗ INVALID');
  expectStatus(live, 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', '✗ INVALID');
});
it('rejects malformed encryption material in self-hosted production doctor (#534)', () => {
  const output = runDoctor([], { NODE_ENV: 'production', SECRETS_ENCRYPTION_KEY: 'short' });
  expectStatus(output, 'SECRETS_ENCRYPTION_KEY', '✗ INVALID');
});
it('does not report optional signing overrides as disabled features with Clerk fallback (#534)', () => {
  const output = runDoctor([], { NODE_ENV: 'production', CLERK_SECRET_KEY: 'sk_test_unit_value' });
  const disabled = output.split('Features currently disabled')[1] ?? '';
  for (const feature of ['Shared capability signing', 'Confirmation capability signing', 'Private event access signing']) {
    expect(disabled).not.toContain(feature);
  }
  expect(output).not.toContain('✗ MISSING       Shared capability signing');
});
it.each(['development', 'preview'])('rejects configured malformed keys in %s doctor (#534)', VERCEL_ENV => {
  expectStatus(runDoctor([], { VERCEL_ENV, SECRETS_ENCRYPTION_KEY: 'short' }), 'SECRETS_ENCRYPTION_KEY', '✗ INVALID');
});
const inventoryKey = "CONFERENCEOS_DATABASE_IDENTIFIERS"; describe('bootstrap runtime configuration parity (#539)', () => {
  it.each(resendConfigCases.filter(([, key]) => Boolean(key?.trim()))
    .map(([label, , value, valid]) => [label, value, valid] as const))('sender %s agrees with delivery', async (_label, value, valid) => {
    vi.stubEnv('VERCEL_ENV', 'production'); vi.stubEnv('MAIL_CAPTURE_MODE', ''); vi.stubEnv('MAIL_CAPTURE_TO', ''); vi.stubEnv('RESEND_API_KEY', 're_unit_value'); vi.stubEnv('RESEND_FROM_EMAIL', value); delivery.send.mockReset().mockResolvedValue({ data: { id: 'email-unit' }, error: null }); const output = runDoctor([], { RESEND_FROM_EMAIL: value }); expectStatus(output, 'RESEND_FROM_EMAIL', valid ? '✓' : value?.trim() ? '△ check' : '○ unset'); expect(isResendConfigured()).toBe(valid); const result = await sendEmail({ to: 'recipient@example.org', subject: 'Unit', html: '<p>Unit</p>' }); expect(result.success).toBe(valid); expect(delivery.send).toHaveBeenCalledTimes(valid ? 1 : 0); if (!valid && value?.trim()) expect(output).toContain('must be a usable sender on a non-reserved domain');
  }); it('refuses a database probe when inventory prevents guard loading', () => {
    const result = runDoctorResult([], { [inventoryKey]: 'not-json',
      DATABASE_URL: 'postgresql://app:local@127.0.0.1:1/conference', NEXT_PUBLIC_APP_URL: 'https://example.org' }); expect(result.status).toBe(1); expectStatus(result.stdout, 'DATABASE_URL', '✗ INVALID'); expect(result.stdout).toContain('Database safety inventory is unavailable; database operations refused'); expect(result.stdout).not.toContain('Database unreachable');
  }); const minimal = Object.fromEntries(Object.keys(example).map(key => [key, key.endsWith('Endpoint') ? 'ep-a' : 'a'])); it.each<[string, string | undefined, boolean]>([
    ['absent', undefined, false], ['empty', '', false], ['whitespace', '  \t  ', false],
    ['malformed JSON', 'not-json', false], ['null', 'null', false], ['array', '[]', false],
    ['string', '"value"', false], ['number', '42', false], ['boolean', 'true', false],
    ['empty object', '{}', false], ['incomplete', '{"orgId":"org-example"}', false],
    ['invalid slot', JSON.stringify({ ...example, canonicalProductionEndpoint: 'bad/endpoint' }), false],
    ...Object.keys(example).map(key => [`missing ${key}`, JSON.stringify({ ...example, [key]: undefined }), false] as [string, string, boolean]),
    ['fictional example', JSON.stringify(example), true],
    ['minimal slots', JSON.stringify(minimal), true],
    ['complete with extra metadata', JSON.stringify({ ...example, note: 'fixture' }), true],
  ])('inventory %s agrees with runtime', (_label, value, valid) => {
    const env = { [inventoryKey]: value }; const output = runDoctor([], env); expectStatus(output, inventoryKey, valid ? '✓' : value?.trim() ? '△ check' : '○ unset'); const resolve = () => resolveOperatorIdentifiers(template, env); if (valid) expect(resolve().installs).toHaveProperty('conference-os-vercel');
    else expect(resolve).toThrow(new RegExp(inventoryKey));
    // Feature catalog gaps do not add required failures; operations still refuse them.
    expect(output).toContain('NOT READY — 2 required item(s) missing. See docs/runbooks/production-setup.md'); if (!valid && value?.trim()) expect(output).toContain('must be a JSON object with every valid install identifier slot'); if (!value?.trim()) expect(output).toContain('Database safety inventory: CONFERENCEOS_DATABASE_IDENTIFIERS');
  });
});
