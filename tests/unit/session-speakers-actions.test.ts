/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { writeSessionPrimaryWithLineupSync } from '@/lib/session-speaker-service';

type SpeakerRow = {
  id: string;
  sessionId: string;
  name: string;
  title: string | null;
  company: string | null;
  imageUrl: string | null;
  linkedinUrl: string | null;
  bio: string | null;
  displayOrder: number;
  clerkUserId: string | null;
  seedBatch: string | null;
};

type SessionRow = {
  id: string;
  eventId: string;
  title: string;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerPhoto: string | null;
  speakerLinkedin: string | null;
  speakerBio: string | null;
  speakerClerkUserId: string | null;
  roomId: string | null;
  startTime: Date;
  endTime: Date;
  sessionType: string;
  capacityOverride: number | null;
};

const state = vi.hoisted(() => ({
  sessions: [] as SessionRow[],
  speakers: [] as SpeakerRow[],
  operations: [] as string[],
  nextId: 0,
}));

function pick<T extends Record<string, unknown>>(row: T, select?: Record<string, unknown>) {
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

function speakersFor(sessionId: string) {
  return state.speakers
    .filter((row) => row.sessionId === sessionId)
    .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id));
}

function withRelations(session: SessionRow, include?: Record<string, unknown>) {
  return {
    ...session,
    track: null,
    room: null,
    ...(include?.speakers ? { speakers: speakersFor(session.id).map((row) =>
      pick(row, (include.speakers as { select?: Record<string, unknown> }).select)) } : {}),
  };
}

const db = vi.hoisted(() => {
  const client = {
    session: {
      create: vi.fn(async ({ data, select }: { data: Partial<SessionRow>; select?: Record<string, unknown> }) => {
        state.operations.push('create:session');
        const created = {
          id: `sess_${++state.nextId}`,
          speakerClerkUserId: null,
          ...data,
        } as SessionRow;
        state.sessions.push(created);
        return select ? pick(created, select) : withRelations(created);
      }),
      findUnique: vi.fn(async ({ where, select }: { where: { id: string }; select?: Record<string, unknown> }) => {
        const found = state.sessions.find((s) => s.id === where.id);
        return found ? pick(found, select) : null;
      }),
      findUniqueOrThrow: vi.fn(async ({ where, include }: { where: { id: string }; include?: Record<string, unknown> }) => {
        const found = state.sessions.find((s) => s.id === where.id);
        if (!found) throw new Error('not found');
        return withRelations(found, include);
      }),
      findFirst: vi.fn(async ({ where, select }: { where: { id: string; eventId: string }; select?: Record<string, unknown> }) => {
        const found = state.sessions.find((s) => s.id === where.id && s.eventId === where.eventId);
        return found ? pick(found, select) : null;
      }),
      findFirstOrThrow: vi.fn(async ({ where, include }: { where: { id: string }; include?: Record<string, unknown> }) => {
        const found = state.sessions.find((s) => s.id === where.id);
        if (!found) throw new Error('not found');
        return withRelations(found, include);
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: string; eventId?: string }; data: Partial<SessionRow> }) => {
        state.operations.push('update:session');
        const found = state.sessions.find(
          (s) => s.id === where.id && (!where.eventId || s.eventId === where.eventId),
        );
        if (!found) return { count: 0 };
        Object.assign(found, data);
        return { count: 1 };
      }),
    },
    sessionSpeaker: {
      create: vi.fn(async ({ data }: { data: Partial<SpeakerRow> }) => {
        const row = { id: `spk_${++state.nextId}`, seedBatch: null, ...data } as SpeakerRow;
        state.speakers.push(row); return { id: row.id };
      }),
      findMany: vi.fn(async ({ where }: { where: { sessionId: string } }) => speakersFor(where.sessionId).map((r) => ({ ...r }))),
      deleteMany: vi.fn(async ({ where }: { where: { sessionId: string; id: string | { in: string[] } } }) => {
        state.operations.push('delete:sessionSpeaker');
        const before = state.speakers.length;
        state.speakers = state.speakers.filter(
          (r) => !(r.sessionId === where.sessionId && (typeof where.id === "string" ? r.id === where.id : where.id.in.includes(r.id))),
        );
        return { count: before - state.speakers.length };
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id?: string; sessionId: string; clerkUserId?: string | null };
          data: Partial<SpeakerRow>;
        }) => {
          state.operations.push('update:sessionSpeaker');
          const matched = state.speakers.filter(
            (r) =>
              r.sessionId === where.sessionId &&
              (where.id === undefined || r.id === where.id) &&
              (where.clerkUserId === undefined || r.clerkUserId === where.clerkUserId),
          );
          for (const found of matched) Object.assign(found, data);
          return { count: matched.length };
        },
      ),
      createMany: vi.fn(async ({ data }: { data: Array<Partial<SpeakerRow>> }) => {
        state.operations.push('create:sessionSpeaker');
        for (const item of data) {
          state.speakers.push({
            id: `spk_${++state.nextId}`,
            title: null,
            company: null,
            imageUrl: null,
            linkedinUrl: null,
            bio: null,
            clerkUserId: null,
            seedBatch: null,
            ...item,
          } as SpeakerRow);
        }
        return { count: data.length };
      }),
    },
    event: {
      findUnique: vi.fn(async () => ({ slug: 'example-conf' })),
    },
    $executeRaw: vi.fn(async () => 0),
    $queryRaw: vi.fn(async (sql: { values?: unknown[] }) => {
      const id = String(sql.values?.[0]);
      state.operations.push(`lock:${id}`);
      const found = state.sessions.find((s) => s.id === id);
      return found
        ? [{ id, speakerName: found.speakerName, speakerClerkUserId: found.speakerClerkUserId }]
        : [];
    }),
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      state.operations.push('begin');
      const result = await callback(client);
      state.operations.push('commit');
      return result;
    }),
  };
  return client;
});

vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn(async () => undefined) }));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/schedule-service', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/schedule-service')>('@/lib/schedule-service');
  return {
    ...actual,
    assertSessionRoomPlacement: vi.fn().mockResolvedValue([]),
    validateSessionRelations: vi.fn().mockResolvedValue(undefined),
  };
});

import {
  createSession,
  updateSession,
} from '../../src/app/(admin)/organizer/events/[slug]/schedule/actions';

function seedSession(overrides: Partial<SessionRow> = {}): SessionRow {
  const session: SessionRow = {
    id: 'sess_panel',
    eventId: 'evt_1',
    title: 'Future of agents',
    speakerName: 'Ada Lovelace',
    speakerTitle: 'Moderator',
    speakerCompany: 'Analytical Engines',
    speakerPhoto: 'https://cdn.example.com/ada.jpg',
    speakerLinkedin: null,
    speakerBio: null,
    speakerClerkUserId: 'user_ada',
    roomId: null,
    startTime: new Date('2027-04-08T14:00:00Z'),
    endTime: new Date('2027-04-08T15:00:00Z'),
    sessionType: 'PANEL',
    capacityOverride: null,
    ...overrides,
  };
  state.sessions.push(session);
  return session;
}

beforeEach(() => {
  state.sessions = [];
  state.speakers = [];
  state.operations = [];
  state.nextId = 0;
  vi.clearAllMocks();
});

describe('organizer panel lineup actions', () => {
  it('creates a panel and its full lineup in one transaction', async () => {
    const created = await createSession('evt_1', {
      title: 'Agents in production',
      speakerName: 'Ada Lovelace',
      speakerTitle: 'Moderator',
      startTime: '2027-04-08T14:00:00.000Z',
      endTime: '2027-04-08T15:00:00.000Z',
      sessionType: 'PANEL',
      coSpeakers: [
        { name: 'Grace Hopper', company: 'US Navy', imageUrl: 'https://cdn.example.com/grace.jpg' },
        { name: 'Linus Torvalds' },
      ],
    });

    expect(state.operations).toEqual([
      'begin',
      'create:session',
      'create:sessionSpeaker',
      'commit',
    ]);
    expect(speakersFor(created.id).map((r) => [r.name, r.displayOrder, r.company])).toEqual([
      ['Ada Lovelace', 0, null],
      ['Grace Hopper', 1, 'US Navy'],
      ['Linus Torvalds', 2, null],
    ]);
    const returned = created as { speakers?: Array<{ name: string }> };
    expect(returned.speakers?.map((s) => s.name)).toEqual([
      'Ada Lovelace',
      'Grace Hopper',
      'Linus Torvalds',
    ]);
  });

  it('creates a single-speaker talk without a transaction or speaker rows', async () => {
    await createSession('evt_1', {
      title: 'Solo talk',
      speakerName: 'Ada Lovelace',
      startTime: '2027-04-08T14:00:00.000Z',
      endTime: '2027-04-08T15:00:00.000Z',
      sessionType: 'TALK',
      coSpeakers: [],
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(state.speakers).toEqual([]);
  });

  it('rejects an unsafe panelist photo before writing anything', async () => {
    await expect(
      createSession('evt_1', {
        title: 'Panel',
        startTime: '2027-04-08T14:00:00.000Z',
        endTime: '2027-04-08T15:00:00.000Z',
        sessionType: 'PANEL',
        coSpeakers: [{ name: 'Grace Hopper', imageUrl: 'javascript:alert(1)' }],
      }),
    ).rejects.toThrow();
    expect(state.operations).toEqual([]);
    expect(state.sessions).toEqual([]);
  });

  it('adds panelists to an existing talk under the session lock, keeping the primary link', async () => {
    seedSession();
    const updated = await updateSession('evt_1', 'sess_panel', {
      title: 'Future of agents',
      coSpeakers: [{ name: 'Grace Hopper' }],
    });

    expect(state.operations).toEqual([
      'begin',
      'lock:sess_panel',
      'update:session',
      'create:sessionSpeaker',
      'commit',
    ]);
    expect(speakersFor('sess_panel').map((r) => [r.name, r.displayOrder, r.clerkUserId])).toEqual([
      ['Ada Lovelace', 0, 'user_ada'],
      ['Grace Hopper', 1, null],
    ]);
    const returned = updated as { speakers?: Array<{ name: string }> };
    expect(returned.speakers?.map((s) => s.name)).toEqual([
      'Ada Lovelace',
      'Grace Hopper',
    ]);
  });

  it('a modal save that renames the primary updates row 0 in place and drops the old link', async () => {
    seedSession();
    state.speakers.push(
      {
        id: 'r_ada', sessionId: 'sess_panel', name: 'Ada Lovelace', title: 'Moderator', company: null,
        imageUrl: 'https://cdn.example.com/ada.jpg', linkedinUrl: null, bio: null, displayOrder: 0,
        clerkUserId: 'user_ada', seedBatch: null,
      },
      {
        id: 'r_grace', sessionId: 'sess_panel', name: 'Grace Hopper', title: null, company: null,
        imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 1, clerkUserId: 'user_grace',
        seedBatch: null,
      },
    );

    await updateSession('evt_1', 'sess_panel', {
      speakerName: 'Jordan Chen',
      speakerTitle: 'Host',
      speakerPhoto: null,
      coSpeakers: [{ id: 'r_grace', name: 'Grace Hopper' }],
    });

    const rows = speakersFor('sess_panel');
    expect(rows.map((r) => [r.id, r.name, r.imageUrl, r.clerkUserId])).toEqual([
      ['r_ada', 'Jordan Chen', null, null],
      ['r_grace', 'Grace Hopper', null, 'user_grace'],
    ]);
    expect(state.sessions[0]!.speakerClerkUserId).toBeNull();
  });

  it("a modal save that clears the primary's photo clears it on the lineup row", async () => {
    seedSession();
    state.speakers.push(
      {
        id: 'r_ada', sessionId: 'sess_panel', name: 'Ada Lovelace', title: 'Moderator', company: null,
        imageUrl: 'https://cdn.example.com/ada.jpg', linkedinUrl: null, bio: null, displayOrder: 0,
        clerkUserId: 'user_ada', seedBatch: null,
      },
      {
        id: 'r_grace', sessionId: 'sess_panel', name: 'Grace Hopper', title: null, company: null,
        imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 1, clerkUserId: null, seedBatch: null,
      },
    );

    await updateSession('evt_1', 'sess_panel', {
      speakerName: 'Ada Lovelace',
      speakerPhoto: null,
      coSpeakers: [{ id: 'r_grace', name: 'Grace Hopper' }],
    });

    expect(speakersFor('sess_panel').map((r) => [r.id, r.imageUrl, r.clerkUserId])).toEqual([
      ['r_ada', null, 'user_ada'],
      ['r_grace', null, null],
    ]);
  });

  it('an empty lineup removes every panelist and keeps the primary row', async () => {
    seedSession();
    state.speakers.push(
      {
        id: 'r_ada', sessionId: 'sess_panel', name: 'Ada Lovelace', title: null, company: null,
        imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 0, clerkUserId: 'user_ada', seedBatch: null,
      },
      {
        id: 'r_grace', sessionId: 'sess_panel', name: 'Grace Hopper', title: null, company: null,
        imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 1, clerkUserId: null, seedBatch: null,
      },
    );
    await updateSession('evt_1', 'sess_panel', { coSpeakers: [] });
    expect(speakersFor('sess_panel').map((r) => r.id)).toEqual(['r_ada']);
  });

  it('a save without coSpeakers leaves the lineup untouched', async () => {
    seedSession();
    state.speakers.push({
      id: 'r_grace', sessionId: 'sess_panel', name: 'Grace Hopper', title: null, company: null,
      imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 1, clerkUserId: null, seedBatch: null,
    });
    const returned = await updateSession('evt_1', 'sess_panel', { title: 'Retitled' });
    expect(returned).not.toHaveProperty('speakers');
    expect(state.operations).toEqual(['update:session']);
    expect(speakersFor('sess_panel').map((r) => r.id)).toEqual(['r_grace']);
  });

  it.each([
    ["speakerName", "name", "Ada Lovelace"],
    ["speakerTitle", "title", "Host"],
    ["speakerCompany", "company", "Engines"],
    ["speakerBio", "bio", "Current biography"],
    ["speakerPhoto", "imageUrl", "https://example.org/current.jpg"],
    ["speakerLinkedin", "linkedinUrl", "https://example.org/current"],
    ["speakerXHandle", null, "ada"],
  ] as const)('returns the complete imported lineup and refreshes the client merge for %s', async (field, rowField, value) => {
    const session = seedSession({ speakerTitle: null, speakerCompany: null, speakerPhoto: null });
    const grace: SpeakerRow = {
      id: 'r_grace', sessionId: session.id, name: 'Grace Hopper', title: 'Admiral', company: null,
      imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 0, clerkUserId: null, seedBatch: null,
    };
    const ada: SpeakerRow = { ...grace, id: 'r_ada', name: 'Ada Lovelace', displayOrder: 1,
      title: 'Old', company: 'Old', bio: 'Old', clerkUserId: 'user_ada' };
    state.speakers.push({ ...grace }, { ...ada });
    const clientSession = { ...session, speakers: [grace, ada] };
    const updated = await updateSession('evt_1', session.id, { [field]: value });
    const expected = [grace, { ...ada, ...(rowField ? { [rowField]: value } : {}) }]
      .map(({ sessionId: _sessionId, clerkUserId: _clerkUserId, ...row }) => row);
    expect(updated).toMatchObject({ [field]: value });
    if ("error" in updated) throw new Error(updated.error);
    if (rowField) expect(updated.speakers).toEqual(expected);
    else expect(updated).not.toHaveProperty('speakers');
    // schedule-builder merges the action response over the current session.
    const merged = [clientSession].map((s) => s.id === session.id ? { ...s, ...updated } : s);
    expect(merged[0]!.speakers).toEqual(rowField ? expected : [grace, ada]);
    expect(clientSession.speakers).toEqual([grace, ada]);
  });

  it('renames an unlinked primary without coSpeakers and preserves the other row and account', async () => {
    seedSession();
    state.sessions[0]!.speakerClerkUserId = null;
    const other = { id: 'r_grace', sessionId: 'sess_panel', name: 'Grace Hopper', title: 'Admiral', company: null,
      imageUrl: null, linkedinUrl: null, bio: 'Owned biography', displayOrder: 1, clerkUserId: 'user_grace', seedBatch: null };
    state.speakers.push({ ...other, id: 'r_ada', name: 'Ada Lovelace', title: 'Old title', bio: 'Old biography',
      displayOrder: 0, clerkUserId: null }, { ...other });
    await updateSession('evt_1', 'sess_panel', { speakerName: 'Jordan Chen', speakerTitle: 'Host',
      speakerBio: 'Current biography', speakerPhoto: null });
    expect(speakersFor('sess_panel')).toEqual([
      expect.objectContaining({ id: 'r_ada', name: 'Jordan Chen', title: 'Host', bio: 'Current biography', clerkUserId: null }),
      other,
    ]);
    await updateSession('evt_1', 'sess_panel', { speakerName: null });
    expect(speakersFor('sess_panel').map(({ name, clerkUserId }) => ({ name, clerkUserId })))
      .toEqual([{ name: 'Grace Hopper', clerkUserId: 'user_grace' }]);
  });

  it.each([
    ['speakerTitle', 'title', 'Host'], ['speakerCompany', 'company', 'Engines'],
    ['speakerPhoto', 'imageUrl', 'https://example.org/new.jpg'],
    ['speakerLinkedin', 'linkedinUrl', 'https://example.org/new'], ['speakerBio', 'bio', 'New bio'],
    ['speakerXHandle', null, 'ada'],
  ] as const)('preserves legacy duplicates on a metadata-only %s save', async (field, rowField, value) => {
    seedSession({ speakerTitle: null, speakerCompany: null, speakerPhoto: null });
    const row: SpeakerRow = { id: 'first', sessionId: 'sess_panel', name: 'Ada Lovelace', title: null,
      company: null, imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 7, clerkUserId: null, seedBatch: null };
    state.speakers = [row, { ...row, id: 'duplicate', name: ' ADA  LOVELACE ', displayOrder: 9 }];
    const before = structuredClone(state.speakers);
    const returned = await updateSession('evt_1', 'sess_panel', { [field]: value });
    expect(returned).toMatchObject({ [field]: value });
    expect(state.speakers).toEqual([rowField ? { ...before[0], [rowField]: value } : before[0], before[1]]);
    if (!returned.success) throw new Error(returned.error);
    if (rowField) {
      expect(returned.speakers).toEqual(state.speakers.map(({ sessionId: _s, clerkUserId: _c, ...row }) => row));
      expect(state.operations).toEqual(['begin', 'lock:sess_panel', 'update:session', 'update:sessionSpeaker', 'commit']);
    } else {
      expect(returned).not.toHaveProperty('speakers');
      expect(state.operations).toEqual(['update:session']);
    }
  });

  it('returns a privacy-safe rename conflict and rolls back the session, links and lineup', async () => {
    seedSession({ speakerTitle: null, speakerCompany: null, speakerPhoto: null });
    const row: SpeakerRow = { id: 'first', sessionId: 'sess_panel', name: 'Ada Lovelace', title: null,
      company: null, imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 7, clerkUserId: 'user_ada', seedBatch: null };
    state.speakers = [row, { ...row, id: 'other', name: 'Grace Hopper', displayOrder: 9, clerkUserId: null }];
    const before = structuredClone({ sessions: state.sessions, speakers: state.speakers });
    db.$transaction.mockImplementationOnce(async (callback) => {
      try { return await callback(db); } catch (error) { Object.assign(state, structuredClone(before)); throw error; }
    });
    expect(await updateSession('evt_1', 'sess_panel', { speakerName: 'Grace Hopper', speakerTitle: 'Host' }))
      .toEqual({ success: false, code: 'ERR_API_006', error: "This speaker is already on the session lineup. Remove that row before making them the primary speaker." });
    expect({ sessions: state.sessions, speakers: state.speakers }).toEqual(before);
  });

  it('a panelist who repeats the primary rolls the whole save back', async () => {
    seedSession();
    db.$transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone({ sessions: state.sessions, speakers: state.speakers });
      try {
        return await callback(db);
      } catch (error) {
        state.sessions = snapshot.sessions;
        state.speakers = snapshot.speakers;
        throw error;
      }
    });
    await expect(
      updateSession('evt_1', 'sess_panel', {
        title: 'Should not stick',
        coSpeakers: [{ name: 'ada lovelace' }],
      }),
    ).rejects.toThrow(/already the primary speaker/);
    expect(state.sessions[0]!.title).toBe('Future of agents');
    expect(state.speakers).toEqual([]);
  });
});


it('requires the actual patch at the shared synchronization boundary', () => {
  type Patch = Parameters<typeof writeSessionPrimaryWithLineupSync>[2];
  expectTypeOf<boolean>().not.toExtend<Patch>();
  expectTypeOf<{ speakerXHandle: string }>().toExtend<Patch>();
});


it('rolls back a same-loose-key strict rename and returns the complete safe organizer conflict', async () => {
  seedSession({ speakerName: 'Alex Rivera' });
  const row: SpeakerRow = { id: 'first', sessionId: 'sess_panel', name: 'Alex Rivera', title: null,
    company: null, imageUrl: null, linkedinUrl: null, bio: null, displayOrder: 7, clerkUserId: 'user_ada', seedBatch: null };
  state.speakers = [row, { ...row, id: 'other', name: 'Alex R. Rivera', displayOrder: 9, clerkUserId: null }];
  const before = structuredClone({ sessions: state.sessions, speakers: state.speakers });
  db.$transaction.mockImplementationOnce(async (callback) => {
    try { return await callback(db); } catch (error) { Object.assign(state, structuredClone(before)); throw error; }
  });
  expect(await updateSession('evt_1', 'sess_panel', { speakerName: 'Alex R. Rivera', speakerTitle: 'Must roll back' }))
    .toEqual({ success: false, code: 'ERR_API_006', error: 'This speaker is already on the session lineup. Remove that row before making them the primary speaker.' });
  expect({ sessions: state.sessions, speakers: state.speakers }).toEqual(before);
});


it.each([null, 'foreign-account'])('metadata-only organizer save never captures a loose-only row linked to %s', async (clerkUserId) => {
  seedSession({ speakerName: 'Alex Rivera', speakerTitle: null, speakerCompany: null, speakerPhoto: null });
  const foreign: SpeakerRow = { id: 'foreign', sessionId: 'sess_panel', name: 'Alex R. Rivera', title: 'Imported title',
    company: 'Imported company', imageUrl: 'https://example.org/foreign.jpg', linkedinUrl: 'https://example.org/foreign',
    bio: 'Foreign biography', displayOrder: 7, clerkUserId, seedBatch: null };
  state.speakers = [foreign, { ...foreign, id: 'panelist', name: 'Jordan Chen', displayOrder: 9, clerkUserId: 'panelist-account' }];
  const before = structuredClone(state.speakers);
  const returned = await updateSession('evt_1', 'sess_panel', { speakerTitle: 'Host' });
  expect(state.speakers).toEqual(before);
  expect(state.sessions[0]).toMatchObject({ speakerName: 'Alex Rivera', speakerTitle: 'Host', speakerClerkUserId: 'user_ada' });
  if (!returned.success) throw new Error(returned.error);
  expect(returned).toMatchObject({ speakerName: 'Alex Rivera', speakerTitle: 'Host' });
  expect(returned.speakers).toEqual(before.map(({ sessionId: _s, clerkUserId: _c, ...row }) => row));
  expect(JSON.stringify(returned.speakers)).not.toMatch(/clerkUserId|foreign-account|panelist-account/);
  expect(state.operations).toEqual(['begin', 'lock:sess_panel', 'update:session', 'commit']);
});


it.each([false, true])('organizer rename-away requires exact shared account ownership: %s', async (shared) => {
  seedSession({ speakerName: 'Ada Lovelace', speakerTitle: null, speakerCompany: null, speakerPhoto: null });
  const foreign: SpeakerRow = { id: 'legacy', sessionId: 'sess_panel', name: 'Ada B. Lovelace', title: null,
    company: null, imageUrl: null, linkedinUrl: null, bio: 'Previous biography', displayOrder: 7,
    clerkUserId: shared ? 'user_ada' : 'foreign-account', seedBatch: null };
  state.speakers = [structuredClone(foreign)];
  const result = await updateSession('evt_1', 'sess_panel', { speakerName: 'Grace Hopper' });
  expect(state.speakers).toEqual(shared ? [{ ...foreign, name: 'Grace Hopper', clerkUserId: null, bio: null }]
    : [foreign, expect.objectContaining({ name: 'Grace Hopper', displayOrder: 0, clerkUserId: null, bio: null })]);
  expect(JSON.stringify(result)).not.toContain('foreign-account');
});

it.each([false, true])('organizer clear requires exact shared account ownership: %s', async (shared) => {
  seedSession({ speakerName: 'Ada Lovelace' });
  const row: SpeakerRow = { id: 'legacy', sessionId: 'sess_panel', name: 'Ada B. Lovelace', title: null, company: null,
    imageUrl: null, linkedinUrl: null, bio: 'Legacy profile', displayOrder: 7, clerkUserId: shared ? 'user_ada' : 'foreign-account', seedBatch: null };
  state.speakers = [structuredClone(row)];
  await updateSession('evt_1', 'sess_panel', { speakerName: null });
  expect(state.speakers).toEqual(shared ? [] : [row]);
  expect(state.sessions[0]?.speakerClerkUserId).toBeNull();
});
