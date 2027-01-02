/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
const state = vi.hoisted(() => ({ client: undefined as unknown, fetch: vi.fn(), log: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'organizer-test' }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/resend-rate-limit', () => ({ waitForResendSendSlot: async () => undefined }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: state.log, warn: state.log }) }));
import { sendSupportCaseReply } from '@/lib/support/outbound';
import { replyToSupportCaseAction } from '@/app/(admin)/organizer/events/[slug]/support/actions/cases';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describeWithPostgres('Support reply delivery outcomes through the real Resend adapter', getDb => {
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    state.fetch.mockReset(); state.log.mockReset();
    vi.stubGlobal('fetch', state.fetch);
    vi.stubEnv('RESEND_API_KEY', 'test-key');
    // These proofs exercise the real adapter against a mocked fetch. Production
    // delivery is the path that still calls Resend.
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('MAIL_CAPTURE_MODE', '');
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: 'Reply proof', startDate: new Date(), endDate: new Date(),
    } });
    const queue = await db.supportQueue.create({ data: {
      eventId: event.id, name: 'Help', slug: 'help', inboundAddress: 'help@example-mail.org',
    } });
    const supportCase = await db.supportCase.create({ data: {
      eventId: event.id, queueId: queue.id, number: 1, subject: 'Private question', fromEmail: 'fixture@example.invalid',
    } });
    const input = { caseId: supportCase.id, eventId: event.id, body: 'Private reply', actorClerkId: 'organizer-test' };
    return { db, event, supportCase, input };
  }
  const keys = () => state.fetch.mock.calls.map(call => new Headers(call[1].headers).get('Idempotency-Key'));
  const payloads = () => state.fetch.mock.calls.map(call => JSON.parse(call[1].body));

  it.each(['missing ID', 'transport', 'server error'])('preserves unknown %s without recording or inviting a fresh send', async kind => {
    const { db, event, supportCase, input } = await fixture();
    const participants = ['alpha@example.invalid', 'beta@example.invalid'].map(email => ({ caseId: supportCase.id, email, source: 'MANUAL' as const }));
    await db.supportCaseParticipant.createMany({ data: participants });
    if (kind === 'transport') state.fetch.mockRejectedValue(new Error('private transport detail'));
    else state.fetch.mockImplementation(async () => new Response(JSON.stringify(kind === 'missing ID' ? {} : { message: 'private provider detail' }), { status: kind === 'missing ID' ? 200 : 500 }));
    const first = await replyToSupportCaseAction(event.slug, supportCase.id, input.body);
    // Unchanged recipients can be returned in a different database order.
    await db.supportCaseParticipant.deleteMany({ where: { caseId: supportCase.id } });
    await db.supportCaseParticipant.createMany({ data: [...participants].reverse() });
    const second = await sendSupportCaseReply(input);
    expect.soft(first).toEqual({ success: false, error: 'Email delivery outcome unknown. Check delivery before taking manual action.', code: 'ERR_EMAIL_002' });
    expect.soft(second).toEqual({ ok: false, error: 'Email delivery outcome unknown. Check delivery before taking manual action.', code: 'ERR_EMAIL_002' });
    expect(await db.supportCaseMessage.count({ where: { caseId: supportCase.id } })).toBe(0);
    expect((await db.supportCase.findUniqueOrThrow({ where: { id: supportCase.id } })).firstResponseAt).toBeNull();
    expect(state.fetch).toHaveBeenCalledTimes(2);
    expect(keys()[0]).toBeTruthy();
    expect.soft(keys()[1]).toBe(keys()[0]);
    expect.soft(payloads()[1]).toEqual(payloads()[0]);
    expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/private|fixture|organizer-test|example-mail/i);
  });

  it('reuses the refused reply key and records only the confirmed success ID', async () => {
    const { db, event, supportCase, input } = await fixture();
    state.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ statusCode: 422, message: 'private provider detail', name: 'validation_error' }), { status: 422 }));
    expect(await replyToSupportCaseAction(event.slug, supportCase.id, input.body)).toEqual({ success: false, error: 'Email delivery failed', code: 'ERR_EMAIL_002' });
    expect(await db.supportCaseMessage.count({ where: { caseId: supportCase.id } })).toBe(0);
    state.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'provider-success' }), { status: 200 }));
    const result = await replyToSupportCaseAction(event.slug, supportCase.id, input.body);
    expect(result).toEqual({ success: true, id: expect.any(String), message: 'Reply sent. First response time recorded.' });
    expect(keys()[1]).toBe(keys()[0]);
    expect(payloads()[1]).toEqual(payloads()[0]);
    expect(await db.supportCaseMessage.findMany({ where: { caseId: supportCase.id } })).toEqual([expect.objectContaining({ direction: 'OUTBOUND', resendEmailId: 'provider-success', bodyText: input.body })]);
    expect((await db.supportCase.findUniqueOrThrow({ where: { id: supportCase.id } })).firstResponseAt).toBeInstanceOf(Date);
    expect(JSON.stringify(state.log.mock.calls)).not.toMatch(/private|fixture/i);
  });

  it('gives changed content and a later thread position distinct reply keys', async () => {
    const { input } = await fixture();
    state.fetch.mockImplementation(async () => new Response('{}', { status: 200 }));
    await sendSupportCaseReply(input);
    state.fetch.mockImplementation(async () => new Response(JSON.stringify({ id: 'provider-success' }), { status: 200 }));
    expect((await sendSupportCaseReply({ ...input, body: 'Different reply' })).ok).toBe(true);
    expect((await sendSupportCaseReply(input)).ok).toBe(true);
    expect(new Set(keys()).size).toBe(3);
  });
}, { runChild: createSetsidPostgresRunner() });
