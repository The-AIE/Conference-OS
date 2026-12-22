/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: presenter confirmation is required before publishing a session that is
 * linked to a CFP submission. Runs against a throwaway PostgreSQL.
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { CfpStatus, PrismaClient } from '@prisma/client';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { PRESENTER_CONFIRMATION_REQUIRED } from '@/lib/session-publish-guard';
import { respondToSpeakerInvitation } from '@/lib/speaker-response';

const state = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: vi.fn(async () => 'fixture-organizer'),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import {
  bulkPublishSessions,
  togglePublishSession,
  updateSession,
} from '@/app/(admin)/organizer/events/[slug]/schedule/actions';
import { updateSession as mcpUpdateSession } from '@/lib/mcp-tools/handlers/sessions';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeWithPostgres('presenter confirmation before publishing (#819)', getDb => {
  const db = () => {
    const client = getDb().client as PrismaClient;
    state.client = client;
    return client;
  };

  async function event() {
    return db().event.create({ data: {
      name: 'Publish guard proof', slug: randomUUID(),
      startDate: new Date('2027-04-08'), endDate: new Date('2027-04-09'),
    } });
  }

  async function session(eventId: string, data: { speakerName?: string | null; sessionType?: 'TALK' | 'BREAK' | 'PANEL'; isPublished?: boolean; speakers?: string[] } = {}) {
    return db().session.create({ data: {
      eventId, title: 'Fixture session',
      speakerName: data.speakerName === undefined ? 'Ada Lovelace' : data.speakerName,
      sessionType: data.sessionType ?? 'TALK',
      isPublished: data.isPublished ?? false,
      startTime: new Date('2027-04-08T14:00:00Z'), endTime: new Date('2027-04-08T15:00:00Z'),
      ...(data.speakers ? { speakers: { create: data.speakers.map((name, i) => ({ name, displayOrder: i })) } } : {}),
    } });
  }

  async function submission(eventId: string, status: CfpStatus, sessionId: string | null, extra: { coPresentersJson?: string } = {}) {
    return db().cfpSubmission.create({ data: {
      eventId, firstName: 'Ada', lastName: 'Lovelace', email: 'ada-' + randomUUID() + '@example.invalid',
      bio: 'Fixture', talkTitle: 'Fixture talk', talkAbstract: 'Fixture', talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS', status, sessionId, ...extra,
    } });
  }

  const published = async (id: string) => (await db().session.findUniqueOrThrow({ where: { id } })).isPublished;
  const statusOf = async (id: string) => (await db().cfpSubmission.findUniqueOrThrow({ where: { id } })).status;

  it.each(['ACCEPTED', 'WITHDRAWN', 'DECLINED', 'SUBMITTED'] as CfpStatus[])(
    'refuses organizer toggle, edit and bulk publish while the linked submission is %s',
    async (status) => {
      const e = await event();
      const s = await session(e.id);
      await submission(e.id, status, s.id);

      await expect(togglePublishSession(s.id)).rejects.toThrow(PRESENTER_CONFIRMATION_REQUIRED);
      expect(await published(s.id)).toBe(false);

      await expect(updateSession(e.id, s.id, { isPublished: true })).rejects.toThrow(PRESENTER_CONFIRMATION_REQUIRED);
      expect(await published(s.id)).toBe(false);

      const ok = await session(e.id, { speakerName: null, sessionType: 'BREAK' });
      await expect(bulkPublishSessions([ok.id, s.id])).rejects.toThrow(PRESENTER_CONFIRMATION_REQUIRED);
      expect(await published(s.id)).toBe(false);
      expect(await published(ok.id)).toBe(false);
    },
  );

  it('publishes a session whose linked submission is CONFIRMED', async () => {
    const e = await event();
    const s = await session(e.id);
    await submission(e.id, 'CONFIRMED', s.id);
    await togglePublishSession(s.id);
    expect(await published(s.id)).toBe(true);
    await togglePublishSession(s.id);
    expect(await published(s.id)).toBe(false);
    await updateSession(e.id, s.id, { isPublished: true });
    expect(await published(s.id)).toBe(true);
  });

  it('preserves unlinked sessions, including blank-name sessions and sessions with no presenter', async () => {
    const e = await event();
    const unlinked = await session(e.id, { speakerName: 'Invited Keynote' });
    const blank = await session(e.id, { speakerName: '' });
    const brk = await session(e.id, { speakerName: null, sessionType: 'BREAK' });
    await bulkPublishSessions([unlinked.id, blank.id, brk.id]);
    expect(await published(unlinked.id)).toBe(true);
    expect(await published(blank.id)).toBe(true);
    expect(await published(brk.id)).toBe(true);
  });

  it('gates a multi-presenter session on its linked submission and keeps a published session editable', async () => {
    const e = await event();
    const panel = await session(e.id, { sessionType: 'PANEL', speakers: ['Ada Lovelace', 'Grace Hopper'] });
    const sub = await submission(e.id, 'ACCEPTED', panel.id, { coPresentersJson: JSON.stringify([{ name: 'Grace Hopper' }]) });
    await expect(togglePublishSession(panel.id)).rejects.toThrow(PRESENTER_CONFIRMATION_REQUIRED);
    expect(await published(panel.id)).toBe(false);

    await db().cfpSubmission.update({ where: { id: sub.id }, data: { status: 'CONFIRMED' } });
    await togglePublishSession(panel.id);
    expect(await published(panel.id)).toBe(true);

    // A published session whose submission later leaves CONFIRMED can still be edited.
    await db().cfpSubmission.update({ where: { id: sub.id }, data: { status: 'WITHDRAWN' } });
    await updateSession(e.id, panel.id, { title: 'Renamed panel', isPublished: true });
    expect((await db().session.findUniqueOrThrow({ where: { id: panel.id } })).title).toBe('Renamed panel');
  });

  it('refuses a programmatic MCP publish until the linked submission is confirmed', async () => {
    const e = await event();
    const s = await session(e.id);
    const sub = await submission(e.id, 'ACCEPTED', s.id);
    const ctx = { keyId: 'fixture-key', eventId: null, scopes: [] } as unknown as Parameters<typeof mcpUpdateSession>[1];
    await expect(mcpUpdateSession({ sessionId: s.id, isPublished: true }, ctx)).rejects.toThrow(PRESENTER_CONFIRMATION_REQUIRED);
    expect(await published(s.id)).toBe(false);
    // Non-publishing programmatic edits are unaffected.
    await mcpUpdateSession({ sessionId: s.id, title: 'Edited title' }, ctx);
    await db().cfpSubmission.update({ where: { id: sub.id }, data: { status: 'CONFIRMED' } });
    await mcpUpdateSession({ sessionId: s.id, isPublished: true }, ctx);
    expect(await published(s.id)).toBe(true);
  });

  it('never publishes an unconfirmed talk when a speaker decline and a publish run concurrently', async () => {
    for (let round = 0; round < 6; round += 1) {
      const e = await event();
      const s = await session(e.id);
      const sub = await submission(e.id, 'ACCEPTED', s.id);
      await db().speakerComm.create({ data: {
        id: 'cfp-accepted-' + sub.id, eventId: e.id, cfpSubmissionId: sub.id,
        recipientEmail: sub.email, recipientName: 'Ada Lovelace', commType: 'CFP_ACCEPTED',
        body: 'Fixture', status: 'SENT', sentAt: new Date(Date.now() - 60 * 60 * 1000),
      } });
      const actor = {
        id: 'user-ada', email: sub.email, verifiedEmails: [sub.email], firstName: 'Ada', lastName: 'Lovelace', imageUrl: null, role: 'speaker',
      };

      const d = db();
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
      // Hold the Session row lock so the decline and the publish queue behind it.
      const holder = d.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${s.id} FOR UPDATE`;
        locked();
        await held;
      }, { timeout: 30_000 });
      await lockTaken;

      const publish = () => (round % 3 === 0
        ? togglePublishSession(s.id)
        : round % 3 === 1
          ? updateSession(e.id, s.id, { isPublished: true })
          : bulkPublishSessions([s.id])).then(() => 'published', (error: unknown) => error);
      const decline = () => respondToSpeakerInvitation(sub.id, actor, 'decline');

      const runs: Promise<unknown>[] = [];
      const publishFirst = round % 2 === 0;
      if (publishFirst) { runs.push(publish()); await sleep(150); runs.push(decline()); }
      else { runs.push(decline()); await sleep(150); runs.push(publish()); }
      await sleep(300);
      release();
      await holder;
      const results = await Promise.all(runs);
      const publishOutcome = publishFirst ? results[0] : results[1];

      expect(await statusOf(sub.id), 'round ' + round).toBe('WITHDRAWN');
      expect(await published(s.id), 'round ' + round).toBe(false);
      expect(publishOutcome, 'round ' + round).toBeInstanceOf(Error);
    }
  });
});
