/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  CONFIRMATION_TOKEN_TTL_MS,
  buildConfirmationUrl,
  confirmationTokenProvesRegistration,
  issueConfirmationToken,
  verifyConfirmationToken,
} from '@/lib/confirmation-token';

const ENV = { CONFIRMATION_TOKEN_SECRET: 'test-confirmation-secret-p1' };
const OTHER_ENV = { CONFIRMATION_TOKEN_SECRET: 'other-secret' };
const NOW = Date.parse('2026-07-29T12:00:00.000Z');

describe('confirmation capability token', () => {
  it('round-trips a token scoped to registration + event slug', () => {
    const token = issueConfirmationToken('reg_1', 'example-conf', NOW, undefined, ENV);
    expect(token).toBeTruthy();
    const payload = verifyConfirmationToken(token!, 'example-conf', NOW, ENV);
    expect(payload).toEqual({
      kind: 'confirm',
      rid: 'reg_1',
      es: 'example-conf',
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

  it('confirmationTokenProvesRegistration accepts only a matching HMAC token', () => {
    const token = issueConfirmationToken('reg_1', 'example-conf', NOW, undefined, ENV);
    expect(
      confirmationTokenProvesRegistration(token, 'example-conf', 'reg_1', NOW, ENV)
    ).toBe(true);
    expect(
      confirmationTokenProvesRegistration(token, 'example-conf', 'reg_other', NOW, ENV)
    ).toBe(false);
    expect(
      confirmationTokenProvesRegistration('anon_abc123', 'example-conf', 'reg_1', NOW, ENV)
    ).toBe(false);
    expect(
      confirmationTokenProvesRegistration(null, 'example-conf', 'reg_1', NOW, ENV)
    ).toBe(false);
  });

  it('binds replacement links to the current transfer count without exposing another credential', () => {
    const url = buildConfirmationUrl('event-a', 'reg_1', { now: NOW, env: ENV, transferCount: 2 });
    const token = new URL(url, 'https://example.com').searchParams.get('token')!;
    expect(verifyConfirmationToken(token, 'event-a', NOW, ENV)).toEqual({ kind: 'confirm', rid: 'reg_1', es: 'event-a', exp: NOW + CONFIRMATION_TOKEN_TTL_MS, tc: 2 });
    expect(confirmationTokenProvesRegistration(token, 'event-a', 'reg_1', NOW, ENV, 2)).toBe(true);
    expect(confirmationTokenProvesRegistration(token, 'event-a', 'reg_1', NOW, ENV, 1)).toBe(false);
    expect(confirmationTokenProvesRegistration(token, 'event-a', 'reg_1', NOW, ENV, 3)).toBe(false);
    const legacy = issueConfirmationToken('reg_1', 'event-a', NOW, undefined, ENV)!;
    expect(confirmationTokenProvesRegistration(legacy, 'event-a', 'reg_1', NOW, ENV, null)).toBe(true);
    expect(confirmationTokenProvesRegistration(legacy, 'event-a', 'reg_1', NOW, ENV, 1)).toBe(false);
  });

  it('buildConfirmationUrl uses token query param, never bare registrationId', () => {
    const url = buildConfirmationUrl('evt', 'reg_abc', { now: NOW, env: ENV });
    expect(url).toContain('/events/evt/confirmation?token=');
    expect(url).not.toContain('registrationId=');
    expect(url).not.toContain('reg_abc');
  });
});
