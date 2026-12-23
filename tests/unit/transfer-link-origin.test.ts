/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ writes: [] as unknown[], deliveries: [] as { html: string }[] }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: 'attacker.test', 'x-forwarded-host': 'attacker.test', 'x-forwarded-proto': 'http' }) }));
vi.mock('@/lib/auth', () => ({ resolveCurrentIdentity: async () => ({ status: 'ok', subject: 'owner', actor: { id: 'owner' } }) }));
vi.mock('@/lib/registration-owner-proof', () => ({ readAnonymousOwnerProof: async () => false }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEventBySlug: async () => {} }));
vi.mock('@/lib/resend', () => ({ sendEmail: async (input: { html: string }) => { state.deliveries.push(input); return { success: true }; } }));
vi.mock('@/lib/db', () => ({ prisma: { registration: {
  findFirst: async () => ({ id: 'reg', email: 'attendee@example.test', clerkUserId: 'owner', status: 'CONFIRMED', checkInAt: null,
    transferCount: 0, transferTokenHash: null, event: { slug: 'event', name: 'Event', ticketTransfersEnabled: true, startDate: new Date('2028-03-01'), timezone: 'UTC' } }),
  updateMany: async (input: unknown) => { state.writes.push(input); return { count: 1 }; },
} } }));
import { requestTicketTransferLink, transferTicket } from '@/app/(public)/events/[eventSlug]/register/transfer/actions';
beforeEach(() => {
  state.writes = []; state.deliveries = [];
  vi.stubEnv('RATE_LIMIT_DISABLED', 'true');
  vi.useFakeTimers(); vi.setSystemTime(new Date('2027-01-01'));
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it.each(['', 'invalid', 'javascript:alert(1)'])('refuses transfer links without a configured HTTP origin: %s', async (origin) => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin);
  expect(await requestTicketTransferLink({ eventSlug: 'event', registrationId: 'reg' })).toEqual({ error: 'Could not create a safe transfer link' });
  expect(state.writes).toEqual([]);
  expect(state.deliveries).toEqual([]);
});
it('sends a link only at the configured origin despite forged host headers', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://conference.example.test/path');
  expect(await requestTicketTransferLink({ eventSlug: 'event', registrationId: 'reg' })).toEqual({ data: { message: 'If this ticket is eligible, a transfer link will be sent to its current attendee email.' } });
  expect(state.writes).toHaveLength(1);
  expect(state.deliveries).toHaveLength(1);
  expect(state.deliveries[0].html).toContain('href="https://conference.example.test/events/event/register/transfer/');
  expect(state.deliveries[0].html).not.toContain('attacker.test');
});

it('refuses the transfer claim without a configured origin before changing ownership', async () => {
  vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
  expect(await transferTicket({ eventSlug: 'event', token: 'A'.repeat(43), firstName: 'New', lastName: 'Holder', email: 'holder@example.test' }))
    .toEqual({ error: 'Could not verify the transfer destination' });
  expect(state.writes).toEqual([]);
  expect(state.deliveries).toEqual([]);
});
