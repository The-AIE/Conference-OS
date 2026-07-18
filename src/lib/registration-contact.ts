/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { normalizePhone } from '@/lib/twilio';

export const SMS_CONSENT_SOURCE = 'registration-form:2026-07';

type SmsPreferenceResult =
  | {
      ok: true;
      value: {
        phone: string | null;
        smsConsent: boolean;
        smsConsentAt: Date | null;
        smsConsentSource: string | null;
      };
    }
  | { ok: false; error: string };

export function parseRegistrationSmsPreferences(
  rawPhone: unknown,
  rawConsent: unknown,
  now = new Date()
): SmsPreferenceResult {
  const phoneText = typeof rawPhone === 'string' ? rawPhone.trim() : '';
  const phone = phoneText ? normalizePhone(phoneText) : null;
  if (phoneText && !phone) {
    return {
      ok: false,
      error: 'Enter a valid mobile number, including the country code if outside the US',
    };
  }

  const smsConsent = rawConsent === true;
  if (smsConsent && !phone) {
    return { ok: false, error: 'Enter a mobile number to receive text updates' };
  }

  return {
    ok: true,
    value: {
      phone,
      smsConsent,
      smsConsentAt: smsConsent ? now : null,
      smsConsentSource: smsConsent ? SMS_CONSENT_SOURCE : null,
    },
  };
}
