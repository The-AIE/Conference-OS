/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import ConfirmationPage from '@/app/(public)/events/[eventSlug]/confirmation/page';

const fixture = vi.hoisted(() => ({
  find: vi.fn(),
  configured: true,
}));
vi.mock('@/lib/db', () => ({ prisma: {
  event: { findUnique: async () => ({ slug: 'festival', name: 'Festival' }) },
  registration: { findFirst: async () => ({ id: 'r1' }), findUnique: fixture.find },
} }));
vi.mock('@/lib/auth', () => ({
  getCurrentSubject: async () => 'owner',
  resolveCurrentIdentity: async () => ({ status: 'ok', subject: 'owner', actor: { id: 'owner' } }),
}));
vi.mock('@/lib/resend', () => ({ isResendConfigured: () => fixture.configured }));
vi.mock('@/lib/twilio', () => ({ isTwilioConfigured: () => false }));

describe('attendee confirmation delivery guidance', () => {
  it('keeps a pending payment separate from confirmation and email delivery', async () => {
    fixture.find.mockResolvedValueOnce({ event: { slug: 'festival' }, status: 'PENDING' });
    const html = renderToStaticMarkup(await ConfirmationPage({
      params: Promise.resolve({ eventSlug: 'festival' }),
      searchParams: Promise.resolve({ registrationId: 'r1' }),
    }));
    expect(html).toContain('Payment processing');
    expect(html).not.toMatch(/confirmation email|Registration Confirmed!/i);
  });

  it.each([
    { name: 'free', paid: false, verified: false, configured: true, explain: true },
    { name: 'already verified', paid: false, verified: true, configured: true, explain: false },
    { name: 'paid', paid: true, verified: false, configured: true, explain: false },
    { name: 'email unavailable', paid: false, verified: false, configured: false, explain: false },
  ])('shows the next step for $name without assuming delivery', async ({ paid, verified, configured, explain }) => {
    fixture.configured = configured;
    fixture.find.mockResolvedValueOnce({
      id: 'r1', eventId: 'e1', clerkUserId: 'owner', status: 'CONFIRMED',
      firstName: 'Test', lastName: 'Guest', email: 'attendee@example.invalid',
      event: { slug: 'festival', name: 'Festival', startDate: new Date('2027-03-01'), timezone: 'UTC' },
      ticketType: { name: 'Pass', price: paid ? 100 : 0 },
      stripePaymentId: paid ? 'payment' : null, paidAmountCents: paid ? 100 : null,
      emailVerifiedAt: verified ? new Date() : null,
    });
    const page = await ConfirmationPage({
      params: Promise.resolve({ eventSlug: 'festival' }),
      searchParams: Promise.resolve({ registrationId: 'r1' }),
    });
    const html = renderToStaticMarkup(page);
    expect(html).toContain('Registration Confirmed!');
    expect(html).not.toContain('A confirmation email has been sent');
    expect(html.includes('For a free ticket, verify your email')).toBe(explain);
    if (!configured) expect(html).toContain('Email verification is unavailable');
  });
});
