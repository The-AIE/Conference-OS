/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { moveScheduledSession, scheduleAcceptedTalk } from '@/lib/schedule-service';

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));

describeWithPostgres('CFP presenter conflicts in PostgreSQL (#723)', getDb => {
  async function fixture(primary: string, stored: string, start = '14:00', end = '15:00') {
    const db = getDb().client;
    state.client = db;
    const venue = await db.venue.create({ data: { name: 'Fixture', address: 'Fixture', city: 'Fixture', state: 'Fixture' } });
    const room = await db.room.create({ data: { venueId: venue.id, name: 'Fixture' } });
    const event = await db.event.create({ data: {
      name: 'Presenter conflict proof', slug: randomUUID(), venueId: venue.id,
      startDate: new Date('2027-04-08'), endDate: new Date('2027-04-09'),
    } });
    await db.session.create({ data: {
      eventId: event.id, title: 'Existing talk', speakerName: primary,
      startTime: new Date(`2027-04-08T${start}:00Z`), endTime: new Date(`2027-04-08T${end}:00Z`),
      speakers: { create: [{ name: 'Unrelated Presenter' }, { name: stored, displayOrder: 1 }] },
    } });
    const submission = await db.cfpSubmission.create({ data: {
      eventId: event.id, firstName: 'Ada', lastName: 'Lovelace', email: 'fixture@example.invalid',
      bio: 'Fixture', talkTitle: 'Proposed talk', talkAbstract: 'Fixture', talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS', status: 'ACCEPTED', coPresentersJson: JSON.stringify([{ name: ' Grace\t Hopper ' }]),
    } });
    const input = { eventId: event.id, submissionId: submission.id, roomId: room.id, startTime: new Date('2027-04-08T14:00:00Z') };
    const snapshot = async () => ({
      sessions: await db.session.findMany({ where: { eventId: event.id }, include: { speakers: true }, orderBy: { id: 'asc' } }),
      submission: await db.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } }),
      audits: await db.auditLog.findMany(),
    });
    return { db, input, snapshot };
  }

  it.each([
    { kind: 'co-presenter versus primary', primary: 'GRACE  HOPPER', stored: 'Katherine Johnson' },
    { kind: 'primary versus co-presenter', primary: 'Katherine Johnson', stored: ' ADA\n LOVELACE ' },
    { kind: 'co-presenter versus co-presenter', primary: 'Katherine Johnson', stored: ' GRACE HOPPER ' },
  ])('rejects $kind without changing persisted state', async ({ primary, stored }) => {
    const f = await fixture(primary, stored);
    const before = await f.snapshot();
    const outcome = await scheduleAcceptedTalk(f.input, 'fixture-organizer').catch(error => error);
    expect.soft(await f.snapshot()).toEqual(before);
    expect(outcome).toMatchObject({ name: 'ScheduleMutationError', code: 'INVALID_PLACEMENT' });
  });

  it.each([
    { kind: 'adjacent before', start: '13:15', end: '14:00', stored: 'GRACE HOPPER' },
    { kind: 'adjacent after', start: '14:45', end: '15:30', stored: 'GRACE HOPPER' },
    { kind: 'distinct people', start: '14:00', end: '15:00', stored: 'Grace Murray Hopper' },
  ])('persists the full lineup for $kind', async ({ start, end, stored }) => {
    const f = await fixture('Katherine Johnson', stored, start, end);
    const result = await scheduleAcceptedTalk(f.input, 'fixture-organizer');
    expect(result.warnings).toEqual([]);
    const saved = await f.db.session.findUniqueOrThrow({ where: { id: result.session.id }, include: { speakers: { orderBy: { displayOrder: 'asc' } } } });
    expect(saved.speakers.map(person => person.name)).toEqual(['Ada Lovelace', ' Grace\t Hopper ']);
    expect((await f.snapshot()).submission.sessionId).toBe(saved.id);
    expect(await f.db.auditLog.count({ where: { entityId: saved.id, action: 'session.scheduled_from_cfp' } })).toBe(1);
  });

  it.each(['assigned', 'unassigned'])('rejects moving an %s co-presented session into a conflict', async kind => {
    const f = await fixture('Katherine Johnson', 'GRACE HOPPER');
    const current = await f.db.session.create({ data: {
      eventId: f.input.eventId, title: 'Moving talk', speakerName: 'Ada Lovelace',
      startTime: new Date('2027-04-08T16:00:00Z'), endTime: new Date('2027-04-08T16:45:00Z'),
      speakers: { create: [{ name: 'Grace Hopper' }] },
    } });
    const before = await f.snapshot();
    const outcome = await moveScheduledSession({
      eventId: f.input.eventId, sessionId: current.id, expected: current,
      target: { roomId: kind === 'assigned' ? f.input.roomId : null, startTime: f.input.startTime, endTime: new Date('2027-04-08T14:45:00Z') },
    }, 'fixture-organizer').catch(error => error);
    expect.soft(await f.snapshot()).toEqual(before);
    expect(outcome).toMatchObject({ name: 'ScheduleMutationError', code: 'INVALID_PLACEMENT' });
  });
}, { runChild: createSetsidPostgresRunner() });
