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
import { PRESENTER_CONFIRMATION_REQUIRED, PresenterConfirmationRequiredError } from '@/lib/session-publish-guard';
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

  const DAY = 24 * 60 * 60 * 1000;
  // Relative dates keep the speaker response window open whenever this runs.
  const eventStart = () => new Date(Date.now() + 60 * DAY);

  async function event() {
    return db().event.create({ data: {
      name: 'Publish guard proof', slug: randomUUID(),
      startDate: eventStart(), endDate: new Date(eventStart().getTime() + DAY),
    } });
  }

  async function session(eventId: string, data: { speakerName?: string | null; sessionType?: 'TALK' | 'BREAK' | 'PANEL'; isPublished?: boolean; speakers?: string[] } = {}) {
    return db().session.create({ data: {
      eventId, title: 'Fixture session',
      speakerName: data.speakerName === undefined ? 'Ada Lovelace' : data.speakerName,
      sessionType: data.sessionType ?? 'TALK',
      isPublished: data.isPublished ?? false,
      startTime: eventStart(), endTime: new Date(eventStart().getTime() + 60 * 60 * 1000),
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

      await expect(togglePublishSession(s.id)).resolves.toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
      expect(await published(s.id)).toBe(false);

      await expect(updateSession(e.id, s.id, { isPublished: true })).rejects.toThrow(PRESENTER_CONFIRMATION_REQUIRED);
      expect(await published(s.id)).toBe(false);

      const ok = await session(e.id, { speakerName: null, sessionType: 'BREAK' });
      await expect(bulkPublishSessions([ok.id, s.id])).resolves.toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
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
    await expect(togglePublishSession(panel.id)).resolves.toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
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

  async function waitForLockWaiters(minimum: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [{ waiting }] = await db().$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted`;
      if (waiting >= minimum) return;
      await sleep(25);
    }
    throw new Error(`fewer than ${minimum} backends waited on a lock`);
  }

  it.each(['toggle', 'edit', 'bulk', 'mcp'] as const)(
    'refuses a %s publish queued behind a withdrawal that holds the Session lock',
    async (path) => {
      const e = await event();
      const s = await session(e.id);
      const sub = await submission(e.id, 'CONFIRMED', s.id);
      const ctx = { keyId: 'fixture-key', eventId: null, scopes: [] } as unknown as Parameters<typeof mcpUpdateSession>[1];
      const d = db();
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
      // Same lock order as the speaker decline: take the Session row lock, then
      // withdraw the submission, and hold both until the publish is queued.
      const withdrawal = d.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${s.id} FOR UPDATE`;
        await tx.cfpSubmission.update({ where: { id: sub.id }, data: { status: 'WITHDRAWN' } });
        locked();
        await held;
      }, { timeout: 30_000 });
      await lockTaken;

      const publish = (path === 'toggle'
        ? togglePublishSession(s.id)
        : path === 'edit'
          ? updateSession(e.id, s.id, { isPublished: true })
          : path === 'bulk'
            ? bulkPublishSessions([s.id])
            : mcpUpdateSession({ sessionId: s.id, isPublished: true }, ctx)
      ).then((value) => value, (error: unknown) => error);
      await waitForLockWaiters(1);
      release();
      await withdrawal;
      const publishOutcome = await publish;

      expect(await statusOf(sub.id)).toBe('WITHDRAWN');
      if (path === 'toggle' || path === 'bulk') {
        expect(publishOutcome).toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
      } else {
        expect(publishOutcome).toBeInstanceOf(PresenterConfirmationRequiredError);
      }
      expect(await published(s.id)).toBe(false);
    },
  );

  it('refuses a publish queued behind an organizer CFP decision that declines the submission', async () => {
    const e = await event();
    const s = await session(e.id);
    const sub = await submission(e.id, 'CONFIRMED', s.id);
    const d = db();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    // The CFP decision writer locks the submission row; hold it while it turns DECLINED.
    const decision = d.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CfpSubmission" WHERE id = ${sub.id} FOR UPDATE`;
      await tx.cfpSubmission.update({ where: { id: sub.id }, data: { status: 'DECLINED' } });
      locked();
      await held;
    }, { timeout: 30_000 });
    await lockTaken;
    const publish = togglePublishSession(s.id).then((value) => value, (error: unknown) => error);
    await waitForLockWaiters(1);
    release();
    await decision;
    expect(await publish).toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
    expect(await published(s.id)).toBe(false);
  });
});
