/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { issuePreferenceToken } from '@/lib/comm-preferences';
import { issueConfirmationToken } from '@/lib/confirmation-token';
import { issueEventAccessToken as issuePasswordToken } from '@/lib/event-access';
const issueEventAccessToken = (slug: string, now: number, env: NodeJS.ProcessEnv) => issuePasswordToken(slug, 'password-hash', now, env);
import { issueCfpReviewerInviteToken, issueCfpReviewerSessionToken } from '@/lib/cfp-reviewer-invite';
import { signSupportChatOwnership } from '@/lib/support-chat-session';
import { issueTestModeToken } from '@/lib/test-mode-server';
import { signGoogleAdsOAuthState } from '@/lib/promotions/channels/google/oauth';
import { signLinkedInOAuthState } from '@/lib/promotions/channels/linkedin/oauth';
import { signMetaOAuthState } from '@/lib/promotions/channels/meta/oauth';
import { buildCustomDomainVerificationToken } from '@/lib/custom-domain';
import { issueMcpOAuthConsent, verifyMcpOAuthConsent } from '@/lib/mcp-oauth';
import { register } from '../../instrumentation';
vi.mock('@/lib/content-pack-load', () => ({ assertContentPackLoads: vi.fn() }));
import { assertSigningSecrets, resolveSigningSecret } from '@/lib/hmac-signing-secret';
const shared = ['NEXTAUTH_SECRET', 'CLERK_SECRET_KEY'];
const reviewer = { reviewerId: 'reviewer', eventId: 'event' };
const oauth = { eventSlug: 'event', clerkUserId: 'user' };
const chains: [string, string[], string, (env: NodeJS.ProcessEnv) => string | null][] = [
  ['preferences', ['COMM_PREFERENCE_TOKEN_SECRET', 'CLERK_SECRET_KEY'], '', e => { for (const key of ['COMM_PREFERENCE_TOKEN_SECRET', 'CLERK_SECRET_KEY']) vi.stubEnv(key, e[key] ?? ''); return issuePreferenceToken('synthetic@example.invalid', new Date(1)); }],
  ['confirmation', ['CONFIRMATION_TOKEN_SECRET', ...shared], 'confirmation-token-dev-only', e => issueConfirmationToken('registration', 'event', 1, 100, e)],
  ['event access', ['EVENT_ACCESS_SECRET', ...shared], 'event-access-dev-only', e => issueEventAccessToken('event', 1, e)],
  ['CFP invite', ['CFP_REVIEWER_INVITE_SECRET', ...shared], 'cfp-reviewer-invite-dev-only', e => issueCfpReviewerInviteToken(reviewer, e).token],
  ['CFP session', ['CFP_REVIEWER_INVITE_SECRET', ...shared], 'cfp-reviewer-invite-dev-only', e => issueCfpReviewerSessionToken(reviewer, e).token],
  ['support chat', ['SUPPORT_CHAT_SECRET', ...shared], 'support-chat-dev-only', e => signSupportChatOwnership(['session'], 1, e)],
  ['test mode', ['TEST_MODE_SECRET', 'CONFIRMATION_TOKEN_SECRET', ...shared], 'test-mode-dev-only-secret', e => issueTestModeToken('attendee', 'admin', 1, 100, e)],
  ['Google OAuth', ['GOOGLE_ADS_CLIENT_SECRET', ...shared], 'google-ads-oauth-dev-only', e => signGoogleAdsOAuthState(oauth, e)],
  ['LinkedIn OAuth', ['LINKEDIN_CLIENT_SECRET', ...shared], 'linkedin-oauth-dev-only', e => signLinkedInOAuthState(oauth, e)],
  ['Meta OAuth', ['META_APP_SECRET', 'FACEBOOK_APP_SECRET', ...shared], 'meta-oauth-dev-only', e => signMetaOAuthState(oauth, e)],
  ['custom domain', ['CUSTOM_DOMAIN_VERIFY_SECRET', 'CLERK_SECRET_KEY', 'NEXTAUTH_SECRET'], 'conferenceos-custom-domain-dev-only', e => buildCustomDomainVerificationToken('event', 'example.org', e)],
];
const environments: NodeJS.ProcessEnv[] = [
  { NODE_ENV: 'production' }, { NODE_ENV: 'production', VERCEL_ENV: 'production' }, { NODE_ENV: 'production', VERCEL_ENV: 'preview' },
  { NODE_ENV: 'development' }, { NODE_ENV: 'test' }, { NODE_ENV: 'production', VERCEL_ENV: 'development' },
  { NODE_ENV: 'production', VERCEL_ENV: 'preview', NEXT_PUBLIC_APP_ENV: 'production' },
];
afterEach(() => vi.unstubAllEnvs());
it.each(chains)('%s uses the ordered secret chain in every environment (#534)', async (name, keys, fallback, issue) => {
  for (const [index, env] of environments.entries()) {
    const production = [0, 1, 2, 6].includes(index);
    for (let start = 0; start <= keys.length; start++) {
      const configured = Object.fromEntries(keys.map((key, i) => [key, i < start ? ' ' : randomBytes(32).toString('base64url')]));
      const input = { ...env, ...configured };
      if (start === keys.length && !fallback) { expect(issue(input)).toBeNull(); continue; }
      if (start === keys.length && (production || (name === 'event access' && env.NODE_ENV !== 'development'))) { expect(() => issue(input)).toThrow(keys[0]); continue; }
      const token = issue(input)!;
      const [body, signature] = name === 'custom domain' ? ['custom-domain|event|example.org', token] : token.split('.');
      const secret = configured[keys[start]] ?? fallback;
      const expected = createHmac('sha256', name === 'event access' ? createHmac('sha256', secret).update('password-hash').digest('base64url') : secret).update(body).digest('base64url');
      expect(signature).toBe(name === 'custom domain' ? expected.slice(0, 32) : expected);
    }
    if (production) expect(() => assertSigningSecrets(env)).toThrow('NEXTAUTH_SECRET');
    else expect(() => assertSigningSecrets(env)).not.toThrow();
    for (const key of ['NODE_ENV', 'VERCEL_ENV', 'NEXT_PUBLIC_APP_ENV', ...shared, 'SECRETS_ENCRYPTION_KEY', 'SENTRY_DSN', 'NEXT_PUBLIC_SENTRY_DSN']) vi.stubEnv(key, env[key] ?? '');
    vi.stubEnv('NEXT_RUNTIME', 'nodejs'); vi.stubEnv('SECRETS_ENCRYPTION_KEY', index === 2 ? '' : randomBytes(32).toString('base64'));
    if (production) await expect(register()).rejects.toThrow(new Error('Boot configuration invalid. Set NEXTAUTH_SECRET or CLERK_SECRET_KEY.'));
    else await expect(register()).resolves.toBeUndefined();
    vi.stubEnv('CLERK_SECRET_KEY', randomBytes(32).toString('base64url'));
    await expect(register()).resolves.toBeUndefined();
    expect(resolveSigningSecret(keys, fallback, { ...env, [keys[0]]: 'configured' })).toBe('configured');
  }
});
it.each(environments)('MCP consent requires configured material in %j (#534)', env => {
  for (const key of ['NODE_ENV', 'VERCEL_ENV', 'NEXT_PUBLIC_APP_ENV', ...shared]) vi.stubEnv(key, env[key] ?? '');
  expect(() => issueMcpOAuthConsent('user', 'session', {})).toThrow(/signing secret/);
  for (const key of shared) {
    const secret = randomBytes(32).toString('base64url'); vi.stubEnv(key, secret);
    const token = issueMcpOAuthConsent('user', 'session', {});
    const [expires, signature] = token.split('.');
    expect(signature).toBe(createHmac('sha256', secret).update(JSON.stringify(['mcp-oauth-consent-v1', 'user', 'session', Number(expires), ...Array(8).fill(null)])).digest('hex'));
    expect(verifyMcpOAuthConsent('user', 'session', {}, token)).toBe(true);
    expect(verifyMcpOAuthConsent('other', 'session', {}, token)).toBe(false);
    vi.stubEnv(key, '');
  }
});
