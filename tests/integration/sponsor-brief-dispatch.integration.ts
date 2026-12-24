/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import type { MorningBriefRecipientData } from '@/lib/morning-brief';

const state = vi.hoisted(() => ({
  client: undefined as unknown,
  verified: vi.fn(),
  email: vi.fn(),
  sms: vi.fn(),
  push: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: state.verified }));
vi.mock('@/lib/resend', () => ({ isResendConfigured: () => true, sendEmail: state.email }));
vi.mock('@/lib/twilio', async original => ({
  ...await original<object>(), isTwilioConfigured: () => true, sendSms: state.sms,
}));
vi.mock('@/lib/web-push', () => ({ sendWebPush: state.push }));
vi.mock('@/lib/public-app-url', () => ({ resolvePublicAppOrigin: () => 'https://conference.example.org' }));
vi.mock('@/inngest/client', () => ({
  inngest: { createFunction: (config: unknown, handler: unknown) => ({ config, handler }) },
}));
import { morningBriefCron, morningBriefRecipientSend } from '@/inngest/morning-brief';
import { listMorningBriefRecipients } from '@/lib/morning-brief-data';

const step = {
  run: async (_name: string, run: () => Promise<unknown>) => run(),
  sendEvent: vi.fn(),
};
type Handler = {
  config: { retries: number; idempotency?: string };
  handler: (input: { step: typeof step; event?: { data: unknown } }) => Promise<unknown>;
};
const cron = morningBriefCron as unknown as Handler;
const worker = morningBriefRecipientSend as unknown as Handler;
const phone = '+12025550111';
const now = new Date('2026-09-14T07:00:00Z');

describeWithPostgres('sponsor morning brief dispatch (#866)', getDb => {
  afterEach(() => { vi.useRealTimers(); });

  async function fixture() {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const db = getDb().client;
    state.client = db;
    const actor = randomUUID();
    const email = actor + '@example.org';
    state.verified.mockResolvedValue([actor]);
    for (const send of [state.email, state.sms, state.push]) send.mockResolvedValue({ success: true });
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: 'Forum', timezone: 'UTC', status: 'PUBLISHED',
      startDate: now, endDate: new Date('2026-09-14T21:00:00Z'),
    } });
    const tier = await db.sponsorTier.create({ data: {
      name: 'Community', price: 0, benefits: [], logoSize: 'small',
    } });
    const addCompany = async (companyName: string, contactName: string) => {
      const sponsor = await db.sponsor.create({ data: { companyName, contactName, contactEmail: email } });
      const deal = await db.eventSponsor.create({ data: { sponsorId: sponsor.id, eventId: event.id, tierId: tier.id } });
      return db.eventSponsorRep.create({ data: { eventSponsorId: deal.id, clerkUserId: actor, isSponsorAdmin: true } });
    };
    const membership = await addCompany('Lake Garden', 'Old name');
    const ticket = await db.ticketType.create({ data: { eventId: event.id, name: 'Pass', quantity: 5, price: 0 } });
    const registration = await db.registration.create({ data: {
      ticketTypeId: ticket.id, eventId: event.id, email: email.toUpperCase(), clerkUserId: actor,
      phone, smsConsent: true, firstName: 'Old', lastName: 'name',
    } });
    const device = (clerkUserId: string | null, expirationTime: bigint | null = null, address = email) =>
      db.pushSubscription.create({ data: {
        email: address, clerkUserId, endpoint: 'https://push.example.org/' + randomUUID(),
        expirationTime, auth: 'synthetic', p256dh: 'synthetic',
      } });
    const queued = await listMorningBriefRecipients(event, now);
    expect(queued).toMatchObject([{ role: 'sponsor', email, phone, smsConsent: true, clerkUserId: actor }]);
    function send(overrides: Partial<MorningBriefRecipientData> = {}) {
      const data = JSON.parse(JSON.stringify({ event, recipient: { ...queued[0], ...overrides } }));
      return worker.handler({ step, event: { data } });
    }
    return { db, actor, email, event, addCompany, membership, registration, device, send };
  }

  it('retries an unavailable identity service before enqueueing or delivering, then delivers once', async () => {
    const { actor, event, device, send } = await fixture();
    await device(actor);
    expect(cron.config.retries).toBeGreaterThan(0);
    expect(worker.config).toMatchObject({ retries: 3, idempotency: 'event.data.idempotencyKey' });
    state.verified.mockRejectedValueOnce(new Error('private provider details'));
    await expect(cron.handler({ step })).rejects.toThrow('Sponsor brief verification unavailable');
    expect(step.sendEvent).not.toHaveBeenCalled();
    await cron.handler({ step });
    expect(step.sendEvent.mock.calls.filter(([id]) => id === 'fan-out-' + event.id + '-0')).toHaveLength(1);
    state.verified.mockRejectedValueOnce(new Error('private provider details'));
    await expect(send()).rejects.toThrow('Sponsor brief verification unavailable');
    for (const delivery of [state.email, state.sms, state.push]) expect(delivery).not.toHaveBeenCalled();
    await expect(send()).resolves.toMatchObject({ emailSent: true, smsSent: true, pushSent: true });
    for (const delivery of [state.email, state.sms, state.push]) expect(delivery).toHaveBeenCalledTimes(1);
  });

  it('withholds SMS for an old company phone or changed consent, account, registration or address', async () => {
    const { send, db, registration } = await fixture();
    await send({ phone: '+12025550199' });
    await send({ smsConsent: null });
    expect(state.sms).not.toHaveBeenCalled();
    for (const change of [
      { status: 'CANCELLED' }, { smsConsent: false }, { phone: '+12025550188' },
      { clerkUserId: randomUUID() }, { email: 'someone@example.org' },
    ] as const) {
      await db.registration.update({ where: { id: registration.id }, data: {
        status: 'CONFIRMED', smsConsent: true, phone, clerkUserId: registration.clerkUserId,
        email: registration.email, ...change,
      } });
      await expect(send()).resolves.toMatchObject({ smsSent: false, emailSent: true });
      expect(state.sms).not.toHaveBeenCalled();
    }
    await db.registration.update({ where: { id: registration.id }, data: {
      status: 'CHECKED_IN', email: registration.email, phone: '(202) 555-0111',
    } });
    await send();
    expect(state.sms).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: phone }));
  });

  it('sends push only to unexpired devices with both the verified account and address', async () => {
    const { send, actor, device } = await fixture();
    await device(null);
    await device(randomUUID());
    await device(actor, BigInt(now.getTime()));
    await device(actor, null, 'other@example.org');
    await expect(send()).resolves.toMatchObject({ pushSent: false });
    expect(state.push).not.toHaveBeenCalled();
    const good = await device(actor, BigInt(now.getTime() + 5000));
    await send();
    expect(state.push).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ endpoint: good.endpoint }), expect.anything());
  });

  it('drops a stale greeting and never trusts a queued role after removal or a verified denial', async () => {
    const { send, db, actor, membership, addCompany, device } = await fixture();
    const current = await addCompany('Cloud Works', 'New contact');
    await device(actor);
    await db.eventSponsorRep.update({ where: { id: membership.id }, data: { removedAt: now } });
    await send();
    expect(state.email.mock.calls[0][0].text).toContain('Cloud Works');
    expect(JSON.stringify([state.email.mock.calls, state.push.mock.calls])).not.toMatch(/Old name|Lake Garden/);
    vi.clearAllMocks();
    state.verified.mockResolvedValueOnce([randomUUID()]);
    await expect(send()).resolves.toMatchObject({ emailReason: 'no_brief' });
    await db.eventSponsorRep.update({ where: { id: current.id }, data: { isSponsorAdmin: false } });
    await expect(send()).resolves.toMatchObject({ emailReason: 'no_brief' });
    for (const delivery of [state.email, state.sms, state.push]) expect(delivery).not.toHaveBeenCalled();
  });
});
