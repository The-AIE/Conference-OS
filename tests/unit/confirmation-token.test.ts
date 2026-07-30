/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  CONFIRMATION_TOKEN_TTL_MS,
  buildConfirmationUrl,
  issueConfirmationToken,
  verifyConfirmationToken,
} from '@/lib/confirmation-token';

const ENV = { CONFIRMATION_TOKEN_SECRET: 'test-confirmation-secret-p1' };
const OTHER_ENV = { CONFIRMATION_TOKEN_SECRET: 'other-secret' };
const NOW = Date.parse('2026-07-29T12:00:00.000Z');

describe('confirmation capability token', () => {
  it('round-trips a token scoped to registration + event slug', () => {
    const token = issueConfirmationToken('reg_1', 'all-things-ai', NOW, undefined, ENV);
    expect(token).toBeTruthy();
    const payload = verifyConfirmationToken(token!, 'all-things-ai', NOW, ENV);
    expect(payload).toEqual({
      kind: 'confirm',
      rid: 'reg_1',
      es: 'all-things-ai',
      exp: NOW + CONFIRMATION_TOKEN_TTL_MS,
    });
  });

  it('rejects wrong event slug, wrong secret, and expired tokens', () => {
    const token = issueConfirmationToken('reg_1', 'event-a', NOW, undefined, ENV)!;
    expect(verifyConfirmationToken(token, 'event-b', NOW, ENV)).toBeNull();
    expect(verifyConfirmationToken(token, 'event-a', NOW, OTHER_ENV)).toBeNull();
    expect(
      verifyConfirmationToken(
        token,
        'event-a',
        NOW + CONFIRMATION_TOKEN_TTL_MS + 1,
        ENV
      )
    ).toBeNull();
  });

  it('rejects tampered payloads', () => {
    const token = issueConfirmationToken('reg_1', 'event-a', NOW, undefined, ENV)!;
    const [body] = token.split('.');
    const tampered = `${body}.not-a-valid-sig`;
    expect(verifyConfirmationToken(tampered, 'event-a', NOW, ENV)).toBeNull();
  });

  it('buildConfirmationUrl uses token query param, never bare registrationId', () => {
    const url = buildConfirmationUrl('evt', 'reg_abc', { now: NOW, env: ENV });
    expect(url).toContain('/events/evt/confirmation?token=');
    expect(url).not.toContain('registrationId=');
    expect(url).not.toContain('reg_abc');
  });
});
