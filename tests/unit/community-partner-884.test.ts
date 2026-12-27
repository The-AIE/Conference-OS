/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { applicationSchema } from '@/lib/community-partner-application';
import { submitCommunityPartnerApplication as submit } from '@/app/(public)/events/[eventSlug]/community-partners/apply/actions';
import { BOTID_PROTECTED_PATHS } from '@/lib/bot-protection-paths';

const mocks = vi.hoisted(() => ({
  limit: vi.fn(), bot: vi.fn(), demo: vi.fn(), event: vi.fn(), transaction: vi.fn(), send: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mocks.event }, $transaction: mocks.transaction } }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: mocks.bot }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEvent: mocks.demo, DemoModeMutationError: class extends Error {} }));
vi.mock('@/lib/rate-limit', () => ({ assertPublicActionRateLimit: mocks.limit }));
vi.mock('@/lib/resend', () => ({ sendEmail: mocks.send }));

const first = { name: ' Casey ', email: 'FIRST@example.org' };
const data = { groupName: ' Test Group ', retryKey: randomUUID(), organizers: [first] };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.limit.mockResolvedValue({ ok: true });
  mocks.bot.mockResolvedValue({ ok: true });
  mocks.event.mockResolvedValue({ id: 'event', name: 'A & B', status: 'PUBLISHED', visibility: 'PUBLIC' });
});

it('canonicalizes organizers and rejects invalid details and privilege-bearing fields', () => {
  expect(applicationSchema.parse(data).organizers).toEqual([{ name: 'Casey', email: 'first@example.org' }]);
  for (const bad of [
    { groupName: ' ' }, { retryKey: ' ' }, { description: 'x'.repeat(2001) },
    { website: 'javascript:alert(1)' }, { website: 'http://localhost' }, { eventId: 'other' },
    { status: 'APPROVED' }, { organizers: [] }, { organizers: [{ ...first, name: '  ' }] },
    { organizers: [first, { name: 'Second', email: 'first@example.org' }] },
    { organizers: [first, { name: 'Second', email: 'invalid' }] },
  ]) expect(applicationSchema.safeParse({ ...data, ...bad }).success).toBe(false);
});

it('protects both public paths and blocks rate, bot, honeypot, private, draft and demo submissions', async () => {
  for (const prefix of ['/events/*', '']) {
    expect(BOTID_PROTECTED_PATHS).toContainEqual({ path: prefix + '/community-partners/apply', method: 'POST' });
  }
  mocks.limit.mockResolvedValueOnce({ ok: false, error: 'limit' });
  expect(await submit('test', data, '')).toEqual({ success: false, error: 'limit' });
  mocks.bot.mockResolvedValueOnce({ ok: false, error: 'bot' });
  expect(await submit('test', data, '')).toEqual({ success: false, error: 'bot' });
  expect(await submit('test', data, 'spam')).toEqual({ success: true });
  expect(mocks.event).not.toHaveBeenCalled();
  for (const event of [null, { status: 'DRAFT' }, { status: 'PUBLISHED', visibility: 'PRIVATE' }]) {
    mocks.event.mockResolvedValueOnce(event);
    expect((await submit('test', data, '')).success).toBe(false);
  }
  mocks.demo.mockRejectedValueOnce(new Error('demo'));
  expect((await submit('test', data, '')).success).toBe(false);
  expect(mocks.demo).toHaveBeenCalledWith('event');
  expect(mocks.transaction).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it('does not announce success or send a receipt when commit fails', async () => {
  mocks.transaction.mockRejectedValueOnce(new Error('commit failed'));
  expect((await submit('test', data, '')).success).toBe(false);
  expect(mocks.send).not.toHaveBeenCalled();
});
