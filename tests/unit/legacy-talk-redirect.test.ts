/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  sessionFindFirst: vi.fn(),
  sessionFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    session: { findFirst: mocks.sessionFindFirst, findMany: mocks.sessionFindMany },
  },
}));

import { resolveLegacyTalkRedirect } from '../../src/lib/legacy-talk-redirect';
import { GET } from '../../src/app/(public)/events/[eventSlug]/talk/[talkSlug]/route';
import { isSessionWithinEventWindow } from '../../src/lib/schedule-editor';
import { seedAllThingsAi2026Archive, type SeedBatchWriteClient } from '../../prisma/seed';

const EVENT = {
  id: 'evt-2025',
  slug: 'all-things-open-ai-2025',
  scheduleStatus: 'PUBLISHED',
  startDate: new Date('2025-03-17T13:00:00Z'),
  endDate: new Date('2025-03-18T22:00:00Z'),
};
const SESSION = {
  id: 'cmsession0001',
  startTime: new Date('2025-03-17T13:00:00Z'),
  endTime: new Date('2025-03-17T16:00:00Z'),
};

describe('resolveLegacyTalkRedirect', () => {
  beforeEach(() => {
    mocks.eventFindUnique.mockReset().mockResolvedValue(EVENT);
    mocks.sessionFindFirst.mockReset().mockResolvedValue(SESSION);
  });

  it('resolves a published talk to its session page', async () => {
    await expect(
      resolveLegacyTalkRedirect('all-things-open-ai-2025', 'building-rag-implementations'),
    ).resolves.toEqual({
      path: '/events/all-things-open-ai-2025/schedule/cmsession0001',
      permanent: true,
    });
    expect(mocks.sessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: 'building-rag-implementations', eventId: 'evt-2025', isPublished: true },
      }),
    );
  });

  it('falls back to the schedule when the talk is unknown or unpublished', async () => {
    mocks.sessionFindFirst.mockResolvedValue(null);
    await expect(resolveLegacyTalkRedirect('all-things-open-ai-2025', 'nope')).resolves.toEqual({
      path: '/events/all-things-open-ai-2025/schedule',
      permanent: false,
    });
  });

  it('falls back to the schedule when the session is outside the event window', async () => {
    mocks.sessionFindFirst.mockResolvedValue({
      ...SESSION,
      startTime: new Date('2024-01-01T10:00:00Z'),
      endTime: new Date('2024-01-01T11:00:00Z'),
    });
    await expect(
      resolveLegacyTalkRedirect('all-things-open-ai-2025', 'building-rag-implementations'),
    ).resolves.toMatchObject({ path: '/events/all-things-open-ai-2025/schedule' });
  });

  it('does not expose sessions of a draft schedule', async () => {
    mocks.eventFindUnique.mockResolvedValue({ ...EVENT, scheduleStatus: 'DRAFT' });
    await expect(
      resolveLegacyTalkRedirect('all-things-open-ai-2025', 'building-rag-implementations'),
    ).resolves.toEqual({ path: '/events/all-things-open-ai-2025/schedule', permanent: false });
    expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
  });

  it('sends an unknown event to the archive', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    await expect(resolveLegacyTalkRedirect('all-things-ai-2025', 'x')).resolves.toEqual({
      path: '/#past',
      permanent: false,
    });
  });
});

describe('GET /events/[eventSlug]/talk/[talkSlug]', () => {
  beforeEach(() => {
    mocks.eventFindUnique.mockReset().mockResolvedValue(EVENT);
    mocks.sessionFindFirst.mockReset().mockResolvedValue(SESSION);
  });

  it('308s to the session page on the same origin', async () => {
    const res = await GET(
      new Request('https://events.allthingsai.org/events/all-things-open-ai-2025/talk/building-rag-implementations'),
      { params: Promise.resolve({ eventSlug: 'all-things-open-ai-2025', talkSlug: 'building-rag-implementations' }) },
    );
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe(
      'https://events.allthingsai.org/events/all-things-open-ai-2025/schedule/cmsession0001',
    );
  });

  it('307s to the schedule when the talk does not resolve', async () => {
    mocks.sessionFindFirst.mockResolvedValue(null);
    const res = await GET(
      new Request('https://events.allthingsai.org/events/all-things-open-ai-2025/talk/gone'),
      { params: Promise.resolve({ eventSlug: 'all-things-open-ai-2025', talkSlug: 'gone' }) },
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe(
      'https://events.allthingsai.org/events/all-things-open-ai-2025/schedule',
    );
  });

  it.each([
    ['session page (308)', SESSION, EVENT, 308, '/events/all-things-open-ai-2025/schedule/cmsession0001'],
    ['schedule fallback (307)', null, EVENT, 307, '/events/all-things-open-ai-2025/schedule'],
    ['archive fallback (307)', null, null, 307, '/'],
  ])('keeps the legacy query string on the %s', async (_label, session, event, status, path) => {
    mocks.sessionFindFirst.mockResolvedValue(session);
    mocks.eventFindUnique.mockResolvedValue(event);
    const res = await GET(
      new Request(
        'https://events.allthingsai.org/events/all-things-open-ai-2025/talk/building-rag-implementations?utm_source=legacy&utm_medium=redirect',
      ),
      { params: Promise.resolve({ eventSlug: 'all-things-open-ai-2025', talkSlug: 'building-rag-implementations' }) },
    );
    expect(res.status).toBe(status);
    const location = new URL(res.headers.get('location')!);
    expect(location.origin).toBe('https://events.allthingsai.org');
    expect(location.pathname).toBe(path);
    expect(location.searchParams.get('utm_source')).toBe('legacy');
    expect(location.searchParams.get('utm_medium')).toBe('redirect');
    if (event === null) expect(location.hash).toBe('#past');
  });

  it.each([
    ['session page (308)', SESSION, EVENT, 308],
    ['schedule fallback (307)', null, EVENT, 307],
    ['archive fallback (307)', null, null, 307],
  ])('keeps every value of a repeated query key on the %s', async (_label, session, event, status) => {
    mocks.sessionFindFirst.mockResolvedValue(session);
    mocks.eventFindUnique.mockResolvedValue(event);
    const res = await GET(
      new Request(
        'https://events.allthingsai.org/events/all-things-open-ai-2025/talk/building-rag-implementations?tag=ai&tag=agents&utm_source=legacy',
      ),
      { params: Promise.resolve({ eventSlug: 'all-things-open-ai-2025', talkSlug: 'building-rag-implementations' }) },
    );
    expect(res.status).toBe(status);
    const location = new URL(res.headers.get('location')!);
    expect(location.searchParams.getAll('tag')).toEqual(['ai', 'agents']);
    expect(location.searchParams.getAll('utm_source')).toEqual(['legacy']);
  });
});

type Row = Record<string, unknown> & { id: string };

/**
 * The 2026 archive exactly as prisma/seed.ts persists it, run through a
 * recording client, then with `slug` removed: the shape of every database
 * seeded before the seed wrote the source slug.
 */
async function seededSluglessArchive() {
  const writes: { model: string; data: Row }[] = [];
  let seq = 0;
  const create = (model: string) => async (args: { data: object }) => {
    seq += 1;
    const data = { ...(args.data as Record<string, unknown>), id: `${model}_${seq}` };
    writes.push({ model, data });
    return { id: data.id };
  };
  const client: SeedBatchWriteClient = {
    venue: { create: create('venue') },
    room: { create: create('room') },
    event: { create: create('event') },
    track: { create: create('track') },
    session: { create: create('session') },
  };
  await seedAllThingsAi2026Archive(client);
  const event = writes.find((w) => w.model === 'event')!.data;
  const sessions = writes
    .filter((w) => w.model === 'session')
    .map(({ data }) => {
      const { slug: _dropped, ...row } = data;
      return { ...row, slug: null } as Row;
    });
  return { event, sessions };
}

describe('resolveLegacyTalkRedirect on the seeded (slugless) 2026 archive', () => {
  let sessions: Row[] = [];

  beforeEach(async () => {
    const seeded = await seededSluglessArchive();
    sessions = seeded.sessions;
    mocks.eventFindUnique.mockReset().mockResolvedValue(seeded.event);
    type Where = { slug?: string | null; eventId?: string; isPublished?: boolean; title?: string };
    const matches = (row: Row, where: Where) =>
      Object.entries(where).every(([key, value]) => (row[key] ?? null) === value);
    mocks.sessionFindFirst
      .mockReset()
      .mockImplementation(async ({ where }: { where: Where }) => sessions.find((r) => matches(r, where)) ?? null);
    mocks.sessionFindMany.mockReset().mockImplementation(async ({ where }: { where: Where }) =>
      sessions
        .filter((r) => matches(r, where))
        .sort((a, b) => (a.startTime as Date).getTime() - (b.startTime as Date).getTime()),
    );
  });

  it('seeds every archive session without a slug in this fixture', () => {
    expect(sessions.length).toBe(64);
    expect(sessions.every((r) => r.slug === null)).toBe(true);
  });

  it('resolves a legacy talk slug to its seeded session page', async () => {
    const row = sessions.find((r) => r.title === 'The Context Economy: Getting More Bang for Your Token')!;
    await expect(
      resolveLegacyTalkRedirect('all-things-ai-2026', 'context-economy-more-bang-for-token'),
    ).resolves.toEqual({
      path: `/events/all-things-ai-2026/schedule/${row.id}`,
      permanent: true,
    });
  });

  it('splits the duplicated title by start-time order', async () => {
    const dupes = sessions
      .filter((r) => r.title === 'Owning the Inference Layer: When and How to Run Your Own Models')
      .sort((a, b) => (a.startTime as Date).getTime() - (b.startTime as Date).getTime());
    expect(dupes).toHaveLength(2);
    await expect(
      resolveLegacyTalkRedirect('all-things-ai-2026', 'owning-inference-layer-deep-thoughts'),
    ).resolves.toMatchObject({ path: `/events/all-things-ai-2026/schedule/${dupes[0].id}`, permanent: true });
    await expect(
      resolveLegacyTalkRedirect('all-things-ai-2026', 'owning-inference-layer-session'),
    ).resolves.toMatchObject({ path: `/events/all-things-ai-2026/schedule/${dupes[1].id}`, permanent: true });
  });

  it('never borrows a row that carries a different slug', async () => {
    for (const row of sessions) row.slug = `other-${row.id}`;
    await expect(
      resolveLegacyTalkRedirect('all-things-ai-2026', 'context-economy-more-bang-for-token'),
    ).resolves.toEqual({ path: '/events/all-things-ai-2026/schedule', permanent: false });
  });

  it('falls back to the schedule for an unknown slug', async () => {
    await expect(resolveLegacyTalkRedirect('all-things-ai-2026', 'not-a-talk')).resolves.toEqual({
      path: '/events/all-things-ai-2026/schedule',
      permanent: false,
    });
    expect(mocks.sessionFindMany).not.toHaveBeenCalled();
  });

  it('resolves every 2026 legacy talk slug the session page would show', async () => {
    let resolved = 0;
    const seen = new Set<string>();
    const { default: source } = await import('../../prisma/seed-data/sessions-2026.json');
    for (const sx of source) {
      const r = await resolveLegacyTalkRedirect('all-things-ai-2026', sx.slug);
      if (r.permanent) {
        resolved += 1;
        expect(seen.has(r.path)).toBe(false);
        seen.add(r.path);
      }
    }
    // Rows outside the event window stay unresolved, matching the 404 on
    // the session page; everything else resolves to a distinct session.
    const event = await mocks.eventFindUnique();
    const visible = sessions.filter((r) =>
      isSessionWithinEventWindow(r.startTime as Date, r.endTime as Date, event.startDate, event.endDate),
    );
    expect(visible.length).toBeGreaterThan(0);
    expect(resolved).toBe(visible.length);
  });
});
