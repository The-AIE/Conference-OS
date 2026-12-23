/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('@/lib/content-pack-load', () => ({ assertContentPackLoads: vi.fn() }));
import { register } from '../../instrumentation';
import { sealSecret } from '@/lib/secrets-encryption';
import { issueConfirmationToken } from '@/lib/confirmation-token';
import { issueEventAccessToken } from '@/lib/event-access';
beforeEach(() => {
  for (const name of ['VERCEL_ENV', 'NEXT_PUBLIC_APP_ENV', 'SECRETS_ENCRYPTION_KEY', 'NEXTAUTH_SECRET', 'CLERK_SECRET_KEY', 'SENTRY_DSN', 'NEXT_PUBLIC_SENTRY_DSN']) vi.stubEnv(name, '');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
});
afterEach(() => vi.unstubAllEnvs());
it('refuses self-hosted production boot without encryption material (#534)', async () => {
  await expect(register()).rejects.toThrow(/SECRETS_ENCRYPTION_KEY/);
});
it('refuses production plaintext writes even when startup was skipped (#534)', () => {
  expect(() => sealSecret('private value', 'test')).toThrow(/SECRETS_ENCRYPTION_KEY/);
});
it('refuses production boot without a shared signing secret (#534)', async () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  await expect(register()).rejects.toThrow(/Set NEXTAUTH_SECRET or CLERK_SECRET_KEY/);
});
it('confirmation and event-access cannot issue built-in-secret capabilities in self-hosted production (#534)', () => {
  expect(() => issueConfirmationToken('registration', 'event', 1, 100, { NODE_ENV: 'production' })).toThrow(/CONFIRMATION_TOKEN_SECRET/);
  expect(() => issueEventAccessToken('event', 'password-hash', 1, { NODE_ENV: 'production' })).toThrow(/EVENT_ACCESS_SECRET/);
});
it('boots self-hosted production with separate encryption and signing material (#534)', async () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('NEXTAUTH_SECRET', randomBytes(32).toString('base64'));
  await expect(register()).resolves.toBeUndefined();
});
it.each([{}, { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'preview', NEXT_PUBLIC_APP_ENV: 'production' }])('names all missing production boot variables in one value-free message (#534)', async env => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  await expect(register()).rejects.toThrow(new Error('Boot configuration invalid. Set SECRETS_ENCRYPTION_KEY to the base64 encoding of 32 random bytes. Set NEXTAUTH_SECRET or CLERK_SECRET_KEY.'));
});
it.each(['development', 'preview'])('rejects configured malformed keys at %s boot (#534)', async VERCEL_ENV => {
  vi.stubEnv('VERCEL_ENV', VERCEL_ENV);
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'short');
  await expect(register()).rejects.toThrow(/SECRETS_ENCRYPTION_KEY/);
  expect(() => sealSecret('private value')).toThrow(/SECRETS_ENCRYPTION_KEY/);
});
