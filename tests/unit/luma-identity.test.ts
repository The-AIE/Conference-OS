/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Luma synthetic clerkUserId threat-model tests (adversarial residual).
 * Session auth uses Clerk session.userId — never a Registration.clerkUserId
 * that starts with `luma:`.
 */
import { describe, expect, it } from 'vitest';
import {
  isLumaSyntheticClerkUserId,
  lumaClerkUserId,
  parseLumaGuestIdFromClerkUserId,
} from '@/lib/luma-guest-import';

describe('Luma synthetic clerkUserId identity (#782/#819 residual)', () => {
  it('encodes guest ids and rejects empty', () => {
    expect(lumaClerkUserId('gst-abc')).toBe('luma:gst-abc');
    expect(lumaClerkUserId('  gst-x  ')).toBe('luma:gst-x');
    expect(lumaClerkUserId('')).toBeNull();
    expect(lumaClerkUserId('   ')).toBeNull();
    expect(lumaClerkUserId('luma:')).toBeNull();
    expect(lumaClerkUserId('luma:gst-1')).toBe('luma:gst-1');
  });

  it('detects synthetic ids and never confuses with a normal Clerk user id', () => {
    expect(isLumaSyntheticClerkUserId('luma:gst-1')).toBe(true);
    expect(isLumaSyntheticClerkUserId('user_2abcXYZ')).toBe(false);
    expect(isLumaSyntheticClerkUserId(null)).toBe(false);
    expect(isLumaSyntheticClerkUserId('')).toBe(false);
    expect(parseLumaGuestIdFromClerkUserId('luma:gst-99')).toBe('gst-99');
    expect(parseLumaGuestIdFromClerkUserId('user_2abcXYZ')).toBeNull();
  });

  it('session subject equality never matches a Luma row for a real Clerk user', () => {
    // Mirrors profile/session queries: where: { clerkUserId: session.userId }
    const sessionUserId = 'user_2RealClerkSessionId';
    const lumaRegistrationClerkUserId = lumaClerkUserId('evt_guest_1');
    expect(lumaRegistrationClerkUserId).not.toBeNull();
    expect(sessionUserId === lumaRegistrationClerkUserId).toBe(false);
    expect(isLumaSyntheticClerkUserId(sessionUserId)).toBe(false);
    expect(isLumaSyntheticClerkUserId(lumaRegistrationClerkUserId)).toBe(true);
  });
});
