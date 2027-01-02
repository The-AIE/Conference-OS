/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACTIVITY_EVENT_NAMES,
  activityRowId,
  buildActivityPayload,
  buildVirtualRegistrationActivityInput,
  isFeedVisibleActivityName,
  normalizeActivityWrite,
} from '@/lib/activity-write';
import { categoryForEventName } from '@/lib/activity-feed';

const mocks = vi.hoisted(() => ({
  log: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    domainEvent: {
      findUnique: mocks.findUnique,
      update: mocks.update,
      create: mocks.create,
    },
  },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    scope: 'activity-write',
    debug: vi.fn(),
    info: vi.fn(),
    warn: mocks.log,
    error: mocks.log,
  }),
}));

import { reconcileActivityRow, recordActivity } from '@/lib/activity-write-server';

describe('activity write path (#789 / C1)', () => {
  beforeEach(() => {
    mocks.findUnique.mockReset();
    mocks.update.mockReset();
    mocks.create.mockReset();
  });

  it('uses DomainEvent-compatible names that map to feed categories', () => {
    for (const name of Object.values(ACTIVITY_EVENT_NAMES)) {
      expect(isFeedVisibleActivityName(name)).toBe(true);
      expect(categoryForEventName(name)).not.toBeNull();
    }
    expect(categoryForEventName(ACTIVITY_EVENT_NAMES.registrationCompleted)).toBe(
      'registration'
    );
    expect(categoryForEventName(ACTIVITY_EVENT_NAMES.checkInCompleted)).toBe(
      'registration'
    );
    expect(
      categoryForEventName(ACTIVITY_EVENT_NAMES.webinarRegistrantImported)
    ).toBe('webinar');
    expect(categoryForEventName(ACTIVITY_EVENT_NAMES.virtualRegistrationCreated)).toBe(
      'webinar'
    );
    expect(categoryForEventName(ACTIVITY_EVENT_NAMES.sponsorStageChanged)).toBe(
      'sponsor'
    );
    expect(categoryForEventName(ACTIVITY_EVENT_NAMES.cfpSubmitted)).toBe('cfp');
  });

  it('builds payload with summary, subject aliases, and idempotency key', () => {
    const payload = buildActivityPayload({
      summary: '  Ada Lovelace registered  ',
      subject: { kind: 'registration', id: 'reg_1' },
      idempotencyKey: 'registration.completed:reg_1',
      fields: {
        email: 'ada@example.com',
        firstName: 'Ada',
        ignoredUndefined: undefined,
      },
    });
    expect(payload).toMatchObject({
      summary: 'Ada Lovelace registered',
      subjectKind: 'registration',
      subjectId: 'reg_1',
      registrationId: 'reg_1',
      idempotencyKey: 'registration.completed:reg_1',
      email: 'ada@example.com',
      firstName: 'Ada',
    });
    expect(payload).not.toHaveProperty('ignoredUndefined');
  });

  it('derives a stable row id for the same (event, name, key) triple', () => {
    const a = activityRowId('evt_1', 'registration.completed', 'reg_1');
    const b = activityRowId('evt_1', 'registration.completed', 'reg_1');
    const c = activityRowId('evt_1', 'registration.completed', 'reg_2');
    expect(a).toBe(b);
    expect(a).toMatch(/^act_[0-9a-f]{32}$/);
    expect(a).not.toBe(c);
  });

  it('rejects missing required fields without touching the database', async () => {
    const missingEvent = normalizeActivityWrite({
      eventId: '  ',
      name: 'registration.created',
      summary: 'x',
    });
    expect(missingEvent.ok).toBe(false);

    const result = await recordActivity({
      eventId: '',
      name: 'registration.created',
      summary: 'x',
    });
    expect(result).toEqual({ ok: false, error: 'eventId is required' });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('writes one DomainEvent row per logical action', async () => {
    mocks.create.mockResolvedValueOnce({ id: 'act_abc' });

    const result = await recordActivity({
      eventId: 'evt_1',
      name: ACTIVITY_EVENT_NAMES.registrationCompleted,
      summary: 'Grace Hopper registered',
      subject: { kind: 'registration', id: 'reg_9' },
      fields: { email: 'grace@example.com' },
      actorType: 'SYSTEM',
      idempotencyKey: 'registration.completed:reg_9',
    });

    expect(result).toEqual({ ok: true, id: 'act_abc', created: true });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    const arg = mocks.create.mock.calls[0][0];
    expect(arg.data.eventId).toBe('evt_1');
    expect(arg.data.name).toBe('registration.completed');
    expect(arg.data.actorType).toBe('SYSTEM');
    expect(arg.data.id).toBe(
      activityRowId('evt_1', 'registration.completed', 'registration.completed:reg_9')
    );
    expect(arg.data.payload).toMatchObject({
      summary: 'Grace Hopper registered',
      registrationId: 'reg_9',
      email: 'grace@example.com',
      idempotencyKey: 'registration.completed:reg_9',
    });
    expect(arg.data.dispatchedAt).toBeInstanceOf(Date);
  });

  it('returns the existing row on retry (unique violation → no duplicate)', async () => {
    const key = 'checkin.completed:reg_1';
    const id = activityRowId('evt_1', 'checkin.completed', key);
    mocks.create.mockRejectedValueOnce({ code: 'P2002', message: 'Unique constraint' });

    const first = await recordActivity({
      eventId: 'evt_1',
      name: ACTIVITY_EVENT_NAMES.checkInCompleted,
      summary: 'Ada checked in',
      subject: { kind: 'registration', id: 'reg_1' },
      idempotencyKey: key,
    });
    expect(first).toEqual({ ok: true, id, created: false });
    expect(mocks.create).toHaveBeenCalledTimes(1);

    // Second retry also unique → still one logical row.
    mocks.create.mockRejectedValueOnce({ code: 'P2002' });
    const second = await recordActivity({
      eventId: 'evt_1',
      name: ACTIVITY_EVENT_NAMES.checkInCompleted,
      summary: 'Ada checked in',
      subject: { kind: 'registration', id: 'reg_1' },
      idempotencyKey: key,
    });
    expect(second).toEqual({ ok: true, id, created: false });
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it('terminalizes a row that races the reconciliation fallback create', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ payload: { reason: 'demo_mode' } });
    const createMany = vi.fn().mockResolvedValueOnce({ count: 0 });
    const update = vi.fn().mockResolvedValueOnce({ id: 'act_refund' });

    const result = await reconcileActivityRow(
      {
        id: 'act_refund',
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        payload: { refundStatus: 'succeeded', summary: 'Refunded' },
        actorType: 'SYSTEM',
        dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
      },
      { domainEvent: { findUnique, createMany, update } }
    );

    expect(result).toEqual({ id: 'act_refund', created: false });
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true })
    );
    expect(findUnique).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_refund' },
      data: {
        payload: {
          reason: 'demo_mode',
          refundStatus: 'succeeded',
          summary: 'Refunded',
        },
      },
    });
  });

  it('keeps an in-flight refund attempt when a late terminal delivery names another refund', async () => {
    const current = {
      refundStatus: 'failed',
      refundAttempt: 2,
      stripeRefundId: null,
      retryAt: 1_700_000_000_000,
      summary: 'Captured payment not confirmed: registration is CANCELLED (REFUND FAILED — manual reconciliation required)',
    };
    const update = vi.fn().mockResolvedValue({ id: 'act_attempt' });
    await reconcileActivityRow(
      {
        id: 'act_attempt',
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        payload: {
          refundStatus: 'succeeded',
          stripeRefundId: 're_attempt_1',
          summary: 'Captured payment not confirmed: registration is CANCELLED (refunded)',
          code: 'ERR_PAY_LOG_CAPTURED_PAYMENT_REJECTED',
        },
        actorType: 'SYSTEM',
        dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
      },
      { domainEvent: { findUnique: vi.fn().mockResolvedValue({ payload: current }), update, createMany: vi.fn() } },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_attempt' },
      data: { payload: current },
    });
  });

  it('leaves attempt, status, and retry time unchanged when a replay arrives before a refund id is stored', async () => {
    const current = {
      refundStatus: 'failed',
      refundAttempt: 1,
      retryAt: 1_700_000_000_000,
      summary: 'Captured payment not confirmed: registration is CANCELLED (REFUND FAILED — manual reconciliation required)',
    };
    const update = vi.fn().mockResolvedValue({ id: 'act_replay' });
    await reconcileActivityRow(
      {
        id: 'act_replay',
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        payload: {
          refundStatus: 'succeeded',
          summary: 'Captured payment not confirmed: registration is CANCELLED (refunded)',
          retryAt: null,
        },
        actorType: 'SYSTEM',
        dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
      },
      { domainEvent: { findUnique: vi.fn().mockResolvedValue({ payload: current }), update, createMany: vi.fn() } },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_replay' },
      data: { payload: current },
    });
    expect(update.mock.calls[0][0].data.payload).toMatchObject({
      refundAttempt: 1,
      refundStatus: 'failed',
      retryAt: 1_700_000_000_000,
    });
  });

  it('does not replace a bound refund id, attempt, status, or retry time on replay', async () => {
    const current = {
      refundStatus: 'failed',
      refundAttempt: 2,
      sweepAttempt: 2,
      stripeRefundId: 're_bound_1',
      retryAt: 1_700_000_000_000,
    };
    const update = vi.fn().mockResolvedValue({ id: 'act_bound' });
    await reconcileActivityRow(
      {
        id: 'act_bound',
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        payload: {
          refundStatus: 'pending',
          stripeRefundId: 're_other',
          refundAttempt: 0,
          retryAt: 1,
        },
        actorType: 'SYSTEM',
        dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
      },
      { domainEvent: { findUnique: vi.fn().mockResolvedValue({ payload: current }), update, createMany: vi.fn() } },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_bound' },
      data: { payload: current },
    });
  });

  it('moves a pending bound refund to terminal once and does not move that terminal state backward', async () => {
    const current = {
      refundStatus: 'pending',
      refundAttempt: 2,
      sweepAttempt: 2,
      stripeRefundId: 're_bound_1',
      retryAt: 1_700_000_000_000,
    };
    const update = vi.fn().mockResolvedValue({ id: 'act_terminal' });
    const store = {
      domainEvent: {
        findUnique: vi.fn().mockResolvedValue({ payload: current }),
        update,
        createMany: vi.fn(),
      },
    };
    const delivery = {
      id: 'act_terminal',
      eventId: 'evt_1',
      name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
      payload: {
        refundStatus: 'succeeded',
        stripeRefundId: 're_bound_1',
        refundAttempt: 9,
        retryAt: 5,
        summary: 'Captured payment not confirmed: registration is CANCELLED (refunded)',
      },
      actorType: 'SYSTEM' as const,
      dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
    };
    await reconcileActivityRow(delivery, store);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_terminal' },
      data: {
        payload: expect.objectContaining({
          refundStatus: 'succeeded',
          stripeRefundId: 're_bound_1',
          refundAttempt: 2,
          sweepAttempt: 2,
          retryAt: null,
        }),
      },
    });
    const terminal = update.mock.calls[0][0].data.payload;
    update.mockClear();
    store.domainEvent.findUnique.mockResolvedValue({ payload: terminal });
    await reconcileActivityRow({
      ...delivery,
      payload: { ...delivery.payload, refundStatus: 'failed', retryAt: 9 },
    }, store);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_terminal' },
      data: { payload: terminal },
    });
  });

  it('settles a failed retry-bound activity when a later succeeded delivery names the same refund', async () => {
    const current = {
      refundStatus: 'failed',
      refundAttempt: 2,
      sweepAttempt: 2,
      stripeRefundId: 're_bound_1',
      retryAt: 1_700_000_000_000,
      summary: 'Captured payment not confirmed: registration is CANCELLED (REFUND FAILED — manual reconciliation required)',
    };
    const update = vi.fn().mockResolvedValue({ id: 'act_late_success' });
    await reconcileActivityRow(
      {
        id: 'act_late_success',
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        payload: {
          refundStatus: 'succeeded',
          stripeRefundId: 're_bound_1',
          refundAttempt: 9,
          retryAt: 5,
          summary: 'Captured payment not confirmed: registration is CANCELLED (refunded)',
        },
        actorType: 'SYSTEM',
        dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
      },
      { domainEvent: { findUnique: vi.fn().mockResolvedValue({ payload: current }), update, createMany: vi.fn() } },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_late_success' },
      data: {
        payload: expect.objectContaining({
          refundStatus: 'succeeded',
          stripeRefundId: 're_bound_1',
          refundAttempt: 2,
          sweepAttempt: 2,
          retryAt: null,
        }),
      },
    });
  });

  it('keeps a failed retry-bound activity failed when a later failed delivery names the same refund', async () => {
    const current = {
      refundStatus: 'failed',
      refundAttempt: 2,
      stripeRefundId: 're_bound_1',
      retryAt: 1_700_000_000_000,
    };
    const update = vi.fn().mockResolvedValue({ id: 'act_late_failed' });
    await reconcileActivityRow(
      {
        id: 'act_late_failed',
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.registrationCapturedPaymentRejected,
        payload: { refundStatus: 'failed', stripeRefundId: 're_bound_1', retryAt: 9 },
        actorType: 'SYSTEM',
        dispatchedAt: new Date('2026-08-29T12:00:00.000Z'),
      },
      { domainEvent: { findUnique: vi.fn().mockResolvedValue({ payload: current }), update, createMany: vi.fn() } },
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'act_late_failed' },
      data: { payload: current },
    });
  });

  it('writes through the supplied store, not global prisma', async () => {
    const txCreate = vi.fn().mockResolvedValue({ id: 'act_tx' });
    mocks.create.mockResolvedValue({ id: 'act_global' });

    const result = await recordActivity(
      {
        eventId: 'evt_1',
        name: ACTIVITY_EVENT_NAMES.projectReanchored,
        summary: 'Project re-anchored',
        actorType: 'HUMAN',
        actorId: 'user1',
      },
      { domainEvent: { create: txCreate } }
    );

    expect(result).toEqual({ ok: true, id: 'act_tx', created: true });
    expect(txCreate).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(txCreate.mock.calls[0][0].data.eventId).toBe('evt_1');
    expect(txCreate.mock.calls[0][0].data.actorId).toBe('user1');
  });

  it('never throws when the database fails — originating op continues', async () => {
    mocks.create.mockRejectedValueOnce(new Error('connection refused'));

    const result = await recordActivity({
      eventId: 'evt_1',
      name: ACTIVITY_EVENT_NAMES.cfpSubmitted,
      summary: 'Talk submitted',
      subject: { kind: 'cfp_submission', id: 'sub_1' },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/connection refused/);
    }
  });

  it('normalizes actor defaults and leaves category for uncategorized names', () => {
    const ok = normalizeActivityWrite({
      eventId: 'evt_1',
      name: 'custom.thing',
      summary: 'Something happened',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.actorType).toBe('SYSTEM');
      expect(ok.value.actorId).toBeNull();
      expect(ok.value.category).toBeNull();
      expect(ok.value.rowId).toBeNull();
    }
  });
});

describe('virtual registration activity (#788 / B3)', () => {
  it('builds a native create row under the Webinar feed category', () => {
    const input = buildVirtualRegistrationActivityInput({
      eventId: 'evt_1',
      action: 'created',
      source: 'native',
      virtualRegistrationId: 'vr_1',
      virtualSessionId: 'vs_9',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      sessionTitle: 'AI Live',
      espSynced: false,
    });

    expect(input.name).toBe(ACTIVITY_EVENT_NAMES.virtualRegistrationCreated);
    expect(input.summary).toBe('Ada Lovelace registered for webinar');
    expect(input.subject).toEqual({
      kind: 'virtual_registration',
      id: 'vr_1',
    });
    expect(input.fields).toMatchObject({
      virtualSessionId: 'vs_9',
      sessionId: 'vs_9',
      sessionTitle: 'AI Live',
      email: 'ada@example.com',
      attendeeName: 'Ada Lovelace',
      source: 'native',
      espSynced: false,
      beehiivSyncStatus: 'PENDING',
    });
    expect(input.idempotencyKey).toBe(
      `${ACTIVITY_EVENT_NAMES.virtualRegistrationCreated}:vr_1`
    );

    const normalized = normalizeActivityWrite(input);
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(normalized.value.category).toBe('webinar');
      expect(normalized.value.payload.virtualRegistrationId).toBe('vr_1');
    }
  });

  it('uses imported event name for Beehiiv pull and CSV create sources', () => {
    const beehiiv = buildVirtualRegistrationActivityInput({
      eventId: 'evt_1',
      action: 'created',
      source: 'beehiiv_pull',
      virtualRegistrationId: 'vr_2',
      virtualSessionId: 'vs_1',
      email: 'grace@example.com',
      firstName: 'Grace',
      lastName: 'Hopper',
      espSynced: true,
      beehiivSyncStatus: 'SUCCESS',
      externalId: 'bh_1',
    });
    expect(beehiiv.name).toBe(ACTIVITY_EVENT_NAMES.webinarRegistrantImported);
    expect(beehiiv.summary).toMatch(/Beehiiv/);
    expect(beehiiv.fields).toMatchObject({
      source: 'beehiiv_pull',
      beehiivSyncStatus: 'SUCCESS',
      espSynced: true,
      externalId: 'bh_1',
    });

    const csv = buildVirtualRegistrationActivityInput({
      eventId: 'evt_1',
      action: 'created',
      source: 'csv_import',
      virtualRegistrationId: 'vr_3',
      virtualSessionId: 'vs_1',
      email: 'alan@example.com',
      firstName: 'Alan',
      lastName: 'Turing',
      espSynced: false,
    });
    expect(csv.name).toBe(ACTIVITY_EVENT_NAMES.webinarRegistrantImported);
    expect(csv.summary).toMatch(/CSV/);
    expect(csv.fields).toMatchObject({ source: 'csv_import' });
  });

  it('surfaces Beehiiv push failures with sync error fields', () => {
    const input = buildVirtualRegistrationActivityInput({
      eventId: 'evt_1',
      action: 'updated',
      source: 'native',
      virtualRegistrationId: 'vr_1',
      virtualSessionId: 'vs_1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      espSynced: false,
      beehiivSyncStatus: 'FAILED',
      beehiivSyncError: 'Beehiiv 500',
      updateKind: 'esp_failed',
    });

    expect(input.name).toBe(ACTIVITY_EVENT_NAMES.virtualRegistrationUpdated);
    expect(input.summary).toMatch(/Beehiiv sync failed/);
    expect(input.summary).toMatch(/Beehiiv 500/);
    expect(input.fields).toMatchObject({
      beehiivSyncStatus: 'FAILED',
      beehiivSyncError: 'Beehiiv 500',
      source: 'native',
      espSynced: false,
    });
    expect(input.idempotencyKey).toBe(
      `${ACTIVITY_EVENT_NAMES.virtualRegistrationUpdated}:vr_1:esp_failed`
    );
    expect(categoryForEventName(input.name)).toBe('webinar');
  });

  it('records esp_success updates separately from creates', () => {
    const input = buildVirtualRegistrationActivityInput({
      eventId: 'evt_1',
      action: 'updated',
      source: 'native',
      virtualRegistrationId: 'vr_1',
      virtualSessionId: 'vs_1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      espSynced: true,
      beehiivSyncStatus: 'SUCCESS',
      externalId: 'reg_9',
      updateKind: 'esp_success',
    });
    expect(input.summary).toMatch(/Beehiiv sync succeeded/);
    expect(input.idempotencyKey).toContain('esp_success');
    expect(input.fields).toMatchObject({
      espSynced: true,
      beehiivSyncStatus: 'SUCCESS',
      externalId: 'reg_9',
    });
  });
});

it('transactional activity propagates P2034 without logging or swallowing it', async () => {
  mocks.log.mockClear();
  const conflict = new Prisma.PrismaClientKnownRequestError('private detail', { code: 'P2034', clientVersion: 'test' });
  const create = vi.fn().mockRejectedValue(conflict);
  await expect(recordActivity({ eventId: 'event', name: ACTIVITY_EVENT_NAMES.sponsorOnboardingCompleted, summary: 'Partner onboarding completed', subject: { kind: 'sponsor', id: 'sponsor' }, actorType: 'HUMAN', actorId: 'actor' }, { domainEvent: { create } }, { transactional: true })).rejects.toBe(conflict);
  expect(create).toHaveBeenCalledTimes(1);
  expect(mocks.log).not.toHaveBeenCalled();
});


it('transactional duplicate preserves the original unique error for the runner', async () => {
  const duplicate = new Prisma.PrismaClientKnownRequestError('private detail', { code: 'P2002', clientVersion: 'test' });
  const create = vi.fn().mockRejectedValue(duplicate);
  await expect(recordActivity({ eventId: 'event', name: ACTIVITY_EVENT_NAMES.checkInCompleted,
    summary: 'Checked in', idempotencyKey: 'same-row' }, { domainEvent: { create } }, { transactional: true })).rejects.toBe(duplicate);
});
