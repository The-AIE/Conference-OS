/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: presenter confirmation is required before publishing a session that is
 * linked to a CFP submission. Runs against a throwaway PostgreSQL.
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { CfpStatus, Prisma, PrismaClient } from '@prisma/client';
import { describeWithPostgres } from '../helpers/postgres-harness';
import {
  PRESENTER_CONFIRMATION_REQUIRED,
  PresenterConfirmationRequiredError,
  toggleSessionPublishedWithConfirmation,
} from '@/lib/session-publish-guard';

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

  function isSessionLockQuery(query: string) {
    return /FOR UPDATE/i.test(query) && /speakerClerkUserId/i.test(query) && /"Session"/i.test(query);
  }

  function isUnlockedPublishWait(query: string) {
    return /UPDATE/i.test(query) && /"Session"/i.test(query) && !/FOR UPDATE/i.test(query);
  }

  async function waitForSessionLockWaiter() {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const rows = await db().$queryRaw<{ query: string }[]>`
        SELECT query FROM pg_stat_activity
        WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND state = 'active'`;
      const queries = rows.map((row) => row.query);
      if (queries.some(isUnlockedPublishWait)) {
        throw new Error('publishing UPDATE waited without the Session lock');
      }
      if (queries.some(isSessionLockQuery)) return;
      await sleep(20);
    }
    throw new Error('publish did not wait on the Session row lock');
  }

  async function raceWithdrawal(sessionId: string, submissionId: string, publish: Promise<unknown>) {
    const d = db();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    // Hold the Session lock, let the publish queue on it, then withdraw.
    // respondToSpeakerInvitation cannot decline a CONFIRMED submission.
    const withdrawal = d.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id", "speakerName", "speakerClerkUserId" FROM "Session" WHERE "id" = ${sessionId} FOR UPDATE`;
      locked();
      await held;
      await tx.cfpSubmission.update({ where: { id: submissionId }, data: { status: 'WITHDRAWN' } });
    }, { timeout: 20_000 });
    await lockTaken;
    const outcome = publish.then((value) => value, (error: unknown) => error);
    try {
      await waitForSessionLockWaiter();
    } finally {
      release();
    }
    await withdrawal;
    return outcome;
  }

  it('refuses a publish-only MCP write when the submission is withdrawn after the Session lock', async () => {
    const e = await event();
    const s = await session(e.id);
    const sub = await submission(e.id, 'CONFIRMED', s.id);
    const ctx = { keyId: 'fixture-key', eventId: null, scopes: [] } as unknown as Parameters<typeof mcpUpdateSession>[1];
    const outcome = await raceWithdrawal(
      s.id,
      sub.id,
      mcpUpdateSession({ sessionId: s.id, isPublished: true }, ctx),
    );
    expect(outcome).toBeInstanceOf(PresenterConfirmationRequiredError);
    expect(await statusOf(sub.id)).toBe('WITHDRAWN');
    expect(await published(s.id)).toBe(false);
  });

  it('never publishes an unconfirmed talk when a speaker decline and a publish run concurrently', async () => {
    for (let round = 0; round < 6; round += 1) {
      const e = await event();
      const s = await session(e.id);
      const sub = await submission(e.id, 'CONFIRMED', s.id);
      const publish = round % 3 === 0
        ? togglePublishSession(s.id)
        : round % 3 === 1
          ? updateSession(e.id, s.id, { isPublished: true })
          : bulkPublishSessions([s.id]);
      const outcome = await raceWithdrawal(s.id, sub.id, publish);
      expect(await statusOf(sub.id), 'round ' + round).toBe('WITHDRAWN');
      expect(await published(s.id), 'round ' + round).toBe(false);
      if (round % 3 === 1) {
        expect(outcome, 'round ' + round).toBeInstanceOf(PresenterConfirmationRequiredError);
      } else {
        expect(outcome, 'round ' + round).toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
      }
    }
  });

  it('refuses a publish queued behind an organizer CFP decision that declines the submission', async () => {
    const e = await event();
    const s = await session(e.id);
    const sub = await submission(e.id, 'CONFIRMED', s.id);
    const d = db();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const decision = d.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CfpSubmission" WHERE "id" = ${sub.id} FOR UPDATE`;
      locked();
      await held;
      await tx.cfpSubmission.update({ where: { id: sub.id }, data: { status: 'DECLINED' } });
    }, { timeout: 20_000 });
    await lockTaken;
    const publish = togglePublishSession(s.id).then((value) => value, (error: unknown) => error);
    const deadline = Date.now() + 8_000;
    let sawSubmissionLock = false;
    try {
      while (Date.now() < deadline) {
        const rows = await db().$queryRaw<{ query: string }[]>`
          SELECT query FROM pg_stat_activity
          WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND state = 'active'`;
        if (rows.some((row) => /FOR UPDATE/i.test(row.query) && /CfpSubmission/i.test(row.query))) {
          sawSubmissionLock = true;
          break;
        }
        await sleep(20);
      }
      if (!sawSubmissionLock) throw new Error('publish did not wait on the submission row lock');
    } finally {
      release();
    }
    await decision;
    expect(await publish).toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
    expect(await statusOf(sub.id)).toBe('DECLINED');
    expect(await published(s.id)).toBe(false);
  });

  // The holder keeps SELECT "id" FROM "Session" FOR UPDATE until pg_stat_activity
  // shows the toggle blocked on that row. A timer is not the proof.
  async function waitForToggleBlockedOnSession() {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const rows = await db().$queryRaw<{ query: string }[]>`
        SELECT query FROM pg_stat_activity
        WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND state = 'active'`;
      if (rows.some((row) => /"Session"/i.test(row.query) && /UPDATE/i.test(row.query))) return;
      await sleep(20);
    }
    throw new Error('toggle did not block on the Session row lock');
  }

  async function raceLiveToggle(
    sessionId: string,
    snapshotPublished: boolean,
    beforeRelease: (tx: Prisma.TransactionClient) => Promise<void> = async () => undefined,
  ) {
    const d = db();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
    const holder = d.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${sessionId} FOR UPDATE`;
      locked();
      await held;
      await beforeRelease(tx);
    }, { timeout: 20_000 });
    await lockTaken;
    const toggle = toggleSessionPublishedWithConfirmation(sessionId, snapshotPublished).then(
      (value) => value,
      (error: unknown) => error,
    );
    let waitError: unknown;
    try {
      await waitForToggleBlockedOnSession();
    } catch (error) {
      waitError = error;
    } finally {
      release();
    }
    await holder;
    const outcome = await toggle;
    if (waitError) throw waitError;
    return outcome;
  }

  it('unpublishes a session another writer published while this toggle waited on the Session lock', async () => {
    const e = await event();
    const s = await session(e.id);
    await raceLiveToggle(s.id, false, async (tx) => {
      await tx.session.update({ where: { id: s.id }, data: { isPublished: true } });
    });
    expect(await published(s.id)).toBe(false);
  });

  it('refuses a snapshot-published toggle when the live row is unpublished and unconfirmed', async () => {
    const e = await event();
    const s = await session(e.id);
    await submission(e.id, 'ACCEPTED', s.id);
    const outcome = await raceLiveToggle(s.id, true);
    expect(outcome).toEqual({ refused: PRESENTER_CONFIRMATION_REQUIRED });
    expect(await published(s.id)).toBe(false);
  });
});
