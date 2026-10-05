/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { buildPaidCheckoutHref } from '@/app/(public)/events/[eventSlug]/register/register-client';

describe('paid checkout redirect URL (#1904)', () => {
  it('includes token when a confirmation capability is present', () => {
    const href = buildPaidCheckoutHref(
      'registration-1',
      'my-event',
      'confirm.token'
    );
    const url = new URL(href, 'http://localhost:3000');
    expect(url.pathname).toBe('/api/checkout');
    expect(url.searchParams.get('registrationId')).toBe('registration-1');
    expect(url.searchParams.get('eventSlug')).toBe('my-event');
    expect(url.searchParams.get('token')).toBe('confirm.token');
  });

  it('keeps registrationId and eventSlug when no confirmation capability is present', () => {
    for (const token of [null, undefined, ''] as const) {
      const href = buildPaidCheckoutHref('registration-1', 'my-event', token);
      const url = new URL(href, 'http://localhost:3000');
      expect(url.pathname).toBe('/api/checkout');
      expect(url.searchParams.get('registrationId')).toBe('registration-1');
      expect(url.searchParams.get('eventSlug')).toBe('my-event');
      expect(url.searchParams.has('token')).toBe(false);
    }
  });
});
