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
};

describe('bootstrap production key validation', () => {
  it('accepts live Clerk and Stripe key prefixes in production mode', () => {
    const output = runDoctor(['--prod'], liveKeys);

    expectStatus(output, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '✓');
    expectStatus(output, 'CLERK_SECRET_KEY', '✓');
    expectStatus(output, 'STRIPE_SECRET_KEY', '✓');
  });

  it.each([
    ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'pk_test_unit_value', 'pk_live_'],
    ['CLERK_SECRET_KEY', 'sk_test_unit_value', 'sk_live_'],
    ['STRIPE_SECRET_KEY', 'sk_test_unit_value', 'sk_live_'],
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

  it('preserves test-key acceptance outside production', () => {
    const output = runDoctor(['--staging'], {
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_unit_value',
      CLERK_SECRET_KEY: 'sk_test_unit_value',
      STRIPE_SECRET_KEY: 'sk_test_unit_value',
    });

    expectStatus(output, 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '✓');
    expectStatus(output, 'CLERK_SECRET_KEY', '✓');
    expectStatus(output, 'STRIPE_SECRET_KEY', '✓');
  });

  it('reports the fail-closed behavior when Clerk is unconfigured', () => {
    const output = runDoctor([], {});

    expect(output).toContain(
      'Clerk not configured → protected routes fail closed to /setup-required',
    );
    expect(output).not.toContain('all admin pages are open to everyone');
  });
});
