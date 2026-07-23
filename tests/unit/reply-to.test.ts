/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  resolveReplyTo,
  resolveReplyToFromIntegration,
  roleReplyToConfigFromIntegration,
} from '@/lib/reply-to';

const ENV_KEYS = [
  'RESEND_REPLY_TO',
  'RESEND_REPLY_TO_ATTENDEE',
  'RESEND_REPLY_TO_VENDOR',
  'RESEND_REPLY_TO_VOLUNTEER',
  'RESEND_REPLY_TO_SPEAKER_GUEST',
] as const;

const originals: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
  {};

for (const key of ENV_KEYS) {
  originals[key] = process.env[key];
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originals[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function clearReplyEnv() {
  for (const key of ENV_KEYS) delete process.env[key];
}

describe('resolveReplyTo (#48)', () => {
  it('returns undefined when nothing is configured (graceful fallback)', () => {
    clearReplyEnv();
    expect(resolveReplyTo('ATTENDEE')).toBeUndefined();
    expect(resolveReplyTo('VENDOR')).toBeUndefined();
    expect(resolveReplyTo(null)).toBeUndefined();
  });

  it('maps each roleKind to its role-specific env, with default fallback', () => {
    clearReplyEnv();
    process.env.RESEND_REPLY_TO = 'support@example.com';
    process.env.RESEND_REPLY_TO_VENDOR = 'vendors@example.com';
    process.env.RESEND_REPLY_TO_VOLUNTEER = 'volunteers@example.com';
    process.env.RESEND_REPLY_TO_SPEAKER_GUEST = 'speakers@example.com';

    expect(resolveReplyTo('ATTENDEE')).toBe('support@example.com');
    expect(resolveReplyTo('VENDOR')).toBe('vendors@example.com');
    expect(resolveReplyTo('VOLUNTEER')).toBe('volunteers@example.com');
    expect(resolveReplyTo('SPEAKER_GUEST')).toBe('speakers@example.com');
  });

  it('prefers role-specific env over the default reply-to', () => {
    clearReplyEnv();
    process.env.RESEND_REPLY_TO = 'default@example.com';
    process.env.RESEND_REPLY_TO_VENDOR = 'vendor-ops@example.com';
    expect(resolveReplyTo('VENDOR')).toBe('vendor-ops@example.com');
    expect(resolveReplyTo('VOLUNTEER')).toBe('default@example.com');
  });

  it('prefers event/config byRole over env', () => {
    clearReplyEnv();
    process.env.RESEND_REPLY_TO_VENDOR = 'env-vendor@example.com';
    expect(
      resolveReplyTo('VENDOR', {
        defaultReplyTo: 'default@example.com',
        byRole: { VENDOR: 'event-vendor@example.com' },
      })
    ).toBe('event-vendor@example.com');
  });

  it('falls back to defaultReplyTo then RESEND_REPLY_TO for unmapped roles', () => {
    clearReplyEnv();
    process.env.RESEND_REPLY_TO = 'env-default@example.com';
    expect(
      resolveReplyTo('VOLUNTEER', { defaultReplyTo: 'event-default@example.com' })
    ).toBe('event-default@example.com');

    expect(resolveReplyTo('VOLUNTEER', { defaultReplyTo: '  ' })).toBe(
      'env-default@example.com'
    );
  });

  it('normalizes unknown roleKind to ATTENDEE mapping path', () => {
    clearReplyEnv();
    process.env.RESEND_REPLY_TO_ATTENDEE = 'attendees@example.com';
    expect(resolveReplyTo('NOT_A_ROLE')).toBe('attendees@example.com');
    expect(resolveReplyTo(undefined)).toBe('attendees@example.com');
  });
});

describe('roleReplyToConfigFromIntegration', () => {
  it('reads Resend integration config keys into a RoleReplyToConfig', () => {
    const config = roleReplyToConfigFromIntegration({
      replyTo: 'hello@example.com',
      replyToVendor: 'vendors@example.com',
      replyToVolunteer: 'vols@example.com',
      replyToSpeakerGuest: 'speakers@example.com',
    });
    expect(config.defaultReplyTo).toBe('hello@example.com');
    expect(config.byRole).toEqual({
      VENDOR: 'vendors@example.com',
      VOLUNTEER: 'vols@example.com',
      SPEAKER_GUEST: 'speakers@example.com',
    });
    expect(resolveReplyToFromIntegration('VENDOR', {
      replyTo: 'hello@example.com',
      replyToVendor: 'vendors@example.com',
    })).toBe('vendors@example.com');
    expect(resolveReplyToFromIntegration('ATTENDEE', {
      replyTo: 'hello@example.com',
    })).toBe('hello@example.com');
  });
});
