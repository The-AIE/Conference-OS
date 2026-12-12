/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import * as rateLimit from '@/lib/rate-limit';

const state = vi.hoisted(() => ({ client: undefined as unknown, actor: vi.fn(), reminder: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/auth', () => ({ requirePageActor: state.actor }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '192.0.2.1' }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/karma', () => ({ tryAwardKarma: vi.fn() }));
vi.mock('@/lib/badges', () => ({ tryAwardEligibleBadges: vi.fn() }));
vi.mock('@/lib/session-reminders-dispatch', () => ({
  scheduleReminderForSignupId: state.reminder,
  cancelSessionReminder: vi.fn(),
}));

import { signUpForSession } from '../../src/app/(public)/events/[eventSlug]/schedule/actions';

const refusal = { success: false, error: 'Too many requests. Try again in a minute.' };
function actor(id: string) {
  return { id, email: `${id}@example.com`, firstName: 'Test', lastName: 'Attendee', role: 'ATTENDEE' };
}

describeWithPostgres('public signup limiter with real reservations (#35)', getDb => {
  beforeEach(() => {
    state.client = getDb().client;
    vi.resetAllMocks();
    vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
    vi.stubEnv('RATE_LIMIT_ENABLED', 'true');
    vi.stubEnv('VERCEL', '0');
    vi.stubEnv('TRUSTED_PROXY_HOPS', '1');
    rateLimit._resetRateLimitForTests();
    rateLimit._setRateLimitBackendForTests('memory');
  });
  afterEach(() => {
    rateLimit._resetRateLimitForTests();
    vi.unstubAllEnvs();
  });

  async function fixture() {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      name: 'Signup proof', slug: randomUUID(), startDate: new Date('2027-04-08'), endDate: new Date('2027-04-09'),
      scheduleStatus: 'PUBLISHED', sessionSignupsEnabled: true,
    } });
    const session = await db.session.create({ data: {
      eventId: event.id, title: 'One seat', startTime: new Date('2027-04-08T14:00:00Z'), endTime: new Date('2027-04-08T15:00:00Z'),
      isPublished: true, capacityOverride: 1,
    } });
    return { db, event, session, input: { sessionId: session.id, name: 'Test Attendee', email: 'form@example.com' } };
  }

  it('concurrent authenticated attempts allocate one seat and one waitlist place without overselling', async () => {
    const { db, event, input } = await fixture();
    state.actor.mockResolvedValueOnce(actor('first')).mockResolvedValueOnce(actor('second'));
    const results = await Promise.all([signUpForSession(event.slug, input), signUpForSession(event.slug, input)]);
    expect(results.map(result => result.success)).toEqual([true, true]);
    expect(results.map(result => result.status).sort()).toEqual(['SIGNED_UP', 'WAITLISTED']);
    const rows = await db.sessionSignup.findMany({ where: { eventId: event.id }, orderBy: { clerkUserId: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.clerkUserId)).toEqual(['first', 'second']);
    expect(rows.filter(row => row.status === 'SIGNED_UP')).toHaveLength(1);
    expect(rows.map(row => row.email)).toEqual(['first@example.com', 'second@example.com']);
    expect(state.reminder).toHaveBeenCalledExactlyOnceWith(rows.find(row => row.status === 'SIGNED_UP')!.id);
  });

  it('duplicate attempts consume the same budget and never create a second reservation', async () => {
    const { db, event, input } = await fixture();
    state.actor.mockResolvedValue(actor('same-attendee'));
    expect(await signUpForSession(event.slug, input)).toMatchObject({ success: true, status: 'SIGNED_UP' });
    for (let i = 1; i < 10; i++) {
      expect(await signUpForSession(event.slug, input)).toEqual({ success: false, error: 'You already have a reservation for this session.' });
    }
    expect(await signUpForSession(event.slug, input)).toEqual(refusal);
    expect(await db.sessionSignup.count({ where: { eventId: event.id } })).toBe(1);
    expect(state.reminder).toHaveBeenCalledTimes(1);
  });

  it('denied attempts exhaust the budget before a later authenticated attempt can write', async () => {
    const { db, event, input } = await fixture();
    state.actor.mockRejectedValue(new Error('Unauthorized'));
    for (let i = 0; i < 10; i++) {
      expect(await signUpForSession(event.slug, input)).toEqual({ success: false, error: 'Sign in to reserve a seat for this session.' });
    }
    state.actor.mockResolvedValue(actor('later-attendee'));
    expect(await signUpForSession(event.slug, input)).toEqual(refusal);
    expect(await db.sessionSignup.count({ where: { eventId: event.id } })).toBe(0);
    expect(state.reminder).not.toHaveBeenCalled();
  });
}, { runChild: createSetsidPostgresRunner() });
