/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACTIVITY_EVENT_NAMES,
  activityRowId,
  buildActivityPayload,
  isFeedVisibleActivityName,
  normalizeActivityWrite,
} from '@/lib/activity-write';
import { categoryForEventName } from '@/lib/activity-feed';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    domainEvent: {
      create: mocks.create,
    },
  },
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    scope: 'activity-write',
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { recordActivity } from '@/lib/activity-write-server';

describe('activity write path (#789 / C1)', () => {
  beforeEach(() => {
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
