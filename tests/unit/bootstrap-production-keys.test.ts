/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const tsxCli = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');

function runDoctor(
  args: string[],
  keys: Record<string, string>,
): string {
  const result = spawnSync(
    process.execPath,
    [tsxCli, 'scripts/bootstrap.ts', ...args],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        NODE_ENV: 'test',
        PATH: process.env.PATH ?? '',
        ...keys,
      },
      timeout: 20_000,
    },
  );

  expect(result.error).toBeUndefined();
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

  it('does not warn when both Clerk keys are valid for the mode', () => {
    const output = runDoctor([], {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value',
      CLERK_SECRET_KEY: 'sk_test_unit_value',
    });

    expect(output).not.toContain('Clerk not fully configured');
  });
});
