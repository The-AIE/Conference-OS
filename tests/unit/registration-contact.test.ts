/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  SMS_CONSENT_SOURCE,
  parseRegistrationSmsPreferences,
} from '@/lib/registration-contact';

describe('registration SMS consent', () => {
  it('requires a valid mobile number when consent is granted', () => {
    expect(parseRegistrationSmsPreferences('', true)).toEqual({
      ok: false,
      error: 'Enter a mobile number to receive text updates',
    });
    expect(parseRegistrationSmsPreferences('123', true)).toEqual({
      ok: false,
      error:
        'Enter a valid mobile number, including the country code if outside the US',
    });
  });

  it('normalizes the number and records consent evidence', () => {
    const now = new Date('2026-07-18T22:30:00.000Z');
    expect(
      parseRegistrationSmsPreferences('(919) 555-0123', true, now)
    ).toEqual({
      ok: true,
      value: {
        phone: '+19195550123',
        smsConsent: true,
        smsConsentAt: now,
        smsConsentSource: SMS_CONSENT_SOURCE,
      },
    });
  });

  it('stores a valid phone without inventing consent', () => {
    expect(parseRegistrationSmsPreferences('+44 20 7946 0958', false)).toEqual({
      ok: true,
      value: {
        phone: '+442079460958',
        smsConsent: false,
        smsConsentAt: null,
        smsConsentSource: null,
      },
    });
  });
});
