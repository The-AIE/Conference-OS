/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  assertMediaRegistrationStatusTransition,
  canTransitionMediaRegistrationStatus,
  isMediaRegistrationStatus,
  MEDIA_REGISTRATION_STATUSES,
} from '@/lib/media-registration';

describe('MediaRegistration status lifecycle (#791)', () => {
  it('exposes SUBMITTED, APPROVED, and DENIED only', () => {
    expect(MEDIA_REGISTRATION_STATUSES).toEqual([
      'SUBMITTED',
      'APPROVED',
      'DENIED',
    ]);
  });

  it('recognizes valid status strings', () => {
    expect(isMediaRegistrationStatus('SUBMITTED')).toBe(true);
    expect(isMediaRegistrationStatus('APPROVED')).toBe(true);
    expect(isMediaRegistrationStatus('DENIED')).toBe(true);
    expect(isMediaRegistrationStatus('PENDING')).toBe(false);
    expect(isMediaRegistrationStatus('')).toBe(false);
    expect(isMediaRegistrationStatus(null)).toBe(false);
  });

  it('allows Submitted → Approved and Submitted → Denied', () => {
    expect(canTransitionMediaRegistrationStatus('SUBMITTED', 'APPROVED')).toBe(
      true
    );
    expect(canTransitionMediaRegistrationStatus('SUBMITTED', 'DENIED')).toBe(
      true
    );
    expect(
      assertMediaRegistrationStatusTransition('SUBMITTED', 'APPROVED')
    ).toEqual({ ok: true });
    expect(
      assertMediaRegistrationStatusTransition('SUBMITTED', 'DENIED')
    ).toEqual({ ok: true });
  });

  it('rejects same-status and reverse transitions (terminal states)', () => {
    expect(canTransitionMediaRegistrationStatus('SUBMITTED', 'SUBMITTED')).toBe(
      false
    );
    expect(canTransitionMediaRegistrationStatus('APPROVED', 'DENIED')).toBe(
      false
    );
    expect(canTransitionMediaRegistrationStatus('DENIED', 'APPROVED')).toBe(
      false
    );
    expect(canTransitionMediaRegistrationStatus('APPROVED', 'SUBMITTED')).toBe(
      false
    );

    const alreadyApproved = assertMediaRegistrationStatusTransition(
      'APPROVED',
      'DENIED'
    );
    expect(alreadyApproved.ok).toBe(false);
    if (!alreadyApproved.ok) {
      expect(alreadyApproved.error).toMatch(/already approved/i);
    }

    const alreadyDenied = assertMediaRegistrationStatusTransition(
      'DENIED',
      'APPROVED'
    );
    expect(alreadyDenied.ok).toBe(false);
    if (!alreadyDenied.ok) {
      expect(alreadyDenied.error).toMatch(/already denied/i);
    }
  });
});
