/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventVisibility, type Prisma } from '@prisma/client';
import { NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { describeWithPostgres, createSetsidPostgresRunner } from '../helpers/postgres-harness';
import { eventAccessCookieName, issueEventAccessToken } from '@/lib/event-access';
import { loadPublicSpeakerRoster } from '@/lib/public-speaker-roster';
import { findPublicSpeakerSessionUncached } from '@/lib/public-speaker-session';
import { GET } from '@/app/api/public/session-card-data/route';
import SpeakerSharePage from '@/app/(public)/events/[eventSlug]/speakers/[speakerId]/share/page';

const state = vi.hoisted(() => ({ client: undefined as unknown, cookie: undefined as string | undefined }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/event-member', () => ({ getEventMemberAccess: async () => null }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => state.cookie ? { value: state.cookie } : undefined }) }));
const startTime = new Date('2099-06-01T10:00:00Z');
const endTime = new Date('2099-06-01T11:00:00Z');

describeWithPostgres('private speaker session capability boundary (#726)', (getDb) => {
  beforeEach(async () => {
    state.client = getDb().client;
    state.cookie = undefined;
    vi.stubEnv('EVENT_ACCESS_SECRET', randomUUID());
    await getDb().client.event.deleteMany();
  });
  afterEach(() => vi.unstubAllEnvs());
  async function fixture(slug = 'private-speaker') {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      slug, name: 'Private gathering', status: 'PUBLISHED', visibility: 'PRIVATE',
      scheduleStatus: 'PUBLISHED', startDate: startTime, endDate: endTime,
      accessPasswordHash: randomUUID(),
    } });
    const session = await db.session.create({ data: {
      eventId: event.id, title: 'Owned eligible talk', speakerName: 'Owned speaker',
      isPublished: true, startTime, endTime,
    } });
    const token = issueEventAccessToken(event.slug, event.accessPasswordHash!);
    return { db, event, session, token };
  }
  function request(slug: string, id: string, token?: string) {
    return new NextRequest(`https://example.invalid/api/public/session-card-data?eventSlug=${slug}&sessionId=${id}`, {
      headers: token ? { cookie: `${eventAccessCookieName(slug)}=${token}` } : {},
    });
  }

  it('loads only the owned eligible private card and share page after server verification', async () => {
    const { event, session, token } = await fixture();
    const response = await GET(request(event.slug, session.id, token));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ title: session.title, eventSlug: event.slug, speakerName: session.speakerName });
    expect(await findPublicSpeakerSessionUncached(event.slug, session.id)).toBeNull();
    expect(await loadPublicSpeakerRoster(event.id)).toEqual([]);
    state.cookie = token;
    const page = await SpeakerSharePage({ params: Promise.resolve({ eventSlug: event.slug, speakerId: session.id }) });
    expect(page.props.talkTitle).toBe(session.title);
  });

  it('keeps the persisted public roster contract on the actual runtime enum', async () => {
    expect(Object.values(EventVisibility).sort()).toEqual(['PRIVATE', 'PUBLIC']);
    const { db, event, session } = await fixture();
    expect(await loadPublicSpeakerRoster(event.id)).toEqual([]);
    await db.event.update({ where: { id: event.id }, data: { visibility: 'PUBLIC' } });
    expect(await loadPublicSpeakerRoster(event.id)).toEqual([{ name: session.speakerName, photo: null, title: null, company: null }]);
    expect((await GET(request(event.slug, session.id))).status).toBe(200);
  });

  it('refuses absent, forged, expired, rotated and other-event unlocks without private content', async () => {
    const { event, session } = await fixture();
    for (const token of [undefined, 'invalid', issueEventAccessToken('another-event', event.accessPasswordHash!),
      issueEventAccessToken(event.slug, 'old-password'), issueEventAccessToken(event.slug, event.accessPasswordHash!, 0)]) {
      const response = await GET(request(event.slug, session.id, token));
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(session.title);
      state.cookie = token;
      await expect(SpeakerSharePage({ params: Promise.resolve({ eventSlug: event.slug, speakerId: session.id }) }))
        .rejects.toMatchObject({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
    }
  });

  it('cannot use a valid unlock to load a cross-event session or an unrelated identifier', async () => {
    const own = await fixture();
    const foreign = await fixture('foreign-speaker');
    for (const id of [foreign.session.id, 'missing']) {
      const response = await GET(request(own.event.slug, id, own.token));
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(foreign.session.title);
    }
    expect((await GET(request(foreign.event.slug, foreign.session.id, own.token))).status).toBe(401);
    expect((await GET(request('missing-event', own.session.id, own.token))).status).toBe(404);
  });

  it.each([
    { isPublished: false }, { sessionType: 'BREAK' }, { sessionType: 'LUNCH' }, { sessionType: 'NETWORKING' },
    { startTime: new Date('2099-06-01T09:59:59Z') }, { endTime: new Date('2099-06-01T11:00:01Z') },
    { endTime: startTime }, { speakerName: '---' },
  ] satisfies Prisma.SessionUpdateInput[])('rejects an ineligible private session despite a valid unlock: %j', async (data) => {
    const { db, event, session, token } = await fixture();
    await db.session.update({ where: { id: session.id }, data });
    const response = await GET(request(event.slug, session.id, token));
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(session.title);
  });

  it.each([{ status: 'DRAFT' }, { status: 'CANCELLED' }, { scheduleStatus: 'DRAFT' }] satisfies Prisma.EventUpdateInput[])(
    'rechecks persisted publication even with a valid unlock: %j', async (data) => {
      const { db, event, session, token } = await fixture();
      await db.event.update({ where: { id: event.id }, data });
      const response = await GET(request(event.slug, session.id, token));
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(session.title);
    },
  );
}, { runChild: createSetsidPostgresRunner() });
