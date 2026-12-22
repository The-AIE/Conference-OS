/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

type SessionRow = {
  id: string;
  eventId: string;
  speakerName: string | null;
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerPhoto: string | null;
  speakerLinkedin: string | null;
  speakerBio: string | null;
  speakerClerkUserId: string | null;
  startTime?: Date;
  endTime?: Date;
  roomId?: string | null;
  title?: string;
  sessionType?: string;
  capacityOverride?: number | null;
};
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
};
type Submission = {
  id: string;
  eventId: string;
  sessionId: string | null;
  status: string;
  firstName: string;
  lastName: string;
  jobTitle: string | null;
  organization: string | null;
  bio: string;
  photoUrl: string | null;
  linkedinUrl: string | null;
};

const state = vi.hoisted(() => ({
  sessions: [] as SessionRow[],
  speakers: [] as SpeakerRow[],
  submissions: [] as Submission[],
  audits: [] as Array<{ action: string; entityType: string; entityId: string; diff: Record<string, unknown> }>,
  nextId: 0,
  failAudit: false,
  locks: new Map<string, Promise<void>>(),
  operations: [] as string[],
}));

/** Let other in-flight calls run, so missing locks show up as races. */
const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

function pick<T extends Record<string, unknown>>(row: T, select?: Record<string, unknown>) {
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

const db = vi.hoisted(() => {
  const makeClient = (releases: Array<() => void> | null) => ({
    session: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, unknown> }) => {
        await yieldTurn();
        state.operations.push(`${releases ? 'tx' : 'root'}:read:${Object.keys(select ?? {}).sort().join(',')}`);
        const found = state.sessions.find((s) => s.id === where.id);
        return found ? pick(found, select) : null;
      },
      update: async ({ where, data, select }: { where: { id: string }; data: Partial<SessionRow>; select?: Record<string, unknown> }) => {
        await yieldTurn();
        const found = state.sessions.find((s) => s.id === where.id)!;
        state.operations.push(`${releases ? 'tx' : 'root'}:write`);
        Object.assign(found, data);
        return pick(found, select);
      },
    },
    cfpSubmission: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, unknown> }) => {
        await yieldTurn();
        const found = state.submissions.find((s) => s.id === where.id);
        return found ? pick(found, select) : null;
      },
    },
    sessionSpeaker: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        await yieldTurn();
        const row = state.speakers.find((r) => r.id === where.id);
        if (!row) return null;
        const session = state.sessions.find((s) => s.id === row.sessionId)!;
        return { sessionId: row.sessionId, session: { eventId: session.eventId } };
      },
      findMany: async ({ where }: { where: { sessionId: string } }) => {
        await yieldTurn();
        return state.speakers
          .filter((r) => r.sessionId === where.sessionId)
          .sort((a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id))
          .map((r) => ({ ...r }));
      },
      create: async ({ data }: { data: Omit<SpeakerRow, 'id'> }) => {
        await yieldTurn();
        const row = { id: `spk_${++state.nextId}`, ...data } as SpeakerRow;
        state.speakers.push(row);
        return { ...row };
      },
      delete: async ({ where }: { where: { id: string } }) => {
        await yieldTurn();
        state.speakers = state.speakers.filter((r) => r.id !== where.id);
        return {};
      },
      deleteMany: async ({ where }: { where: { id: string; sessionId: string } }) => {
        await yieldTurn();
        const before = state.speakers.length;
        state.speakers = state.speakers.filter((r) => !(r.id === where.id && r.sessionId === where.sessionId));
        return { count: before - state.speakers.length };
      },
      updateMany: async ({ where, data }: { where: { id?: string; sessionId: string; clerkUserId?: string }; data: Partial<SpeakerRow> }) => {
        await yieldTurn();
        const matched = state.speakers.filter(
          (r) =>
            r.sessionId === where.sessionId &&
            (where.id === undefined || r.id === where.id) &&
            (where.clerkUserId === undefined || r.clerkUserId === where.clerkUserId),
        );
        for (const row of matched) Object.assign(row, data);
        return { count: matched.length };
      },
    },
    auditLog: {
      create: async ({ data }: { data: { action: string; entityType: string; entityId: string; diff: Record<string, unknown> } }) => {
        if (state.failAudit) throw new Error('audit insert failed: connection reset');
        state.audits.push({ action: data.action, entityType: data.entityType, entityId: data.entityId, diff: data.diff });
        return { id: `audit-${state.audits.length}`, createdAt: new Date('2026-12-01') };
      },
    },
    $executeRaw: async () => 0,
    $queryRaw: async (sql: { strings?: readonly string[]; values?: unknown[] }) => {
      // Only a SELECT ... FROM "Session" ... FOR UPDATE on a session id takes
      // the per-session lock (held until the transaction ends). Anything else
      // locks nothing, so a service that dropped FOR UPDATE fails the
      // concurrency test instead of passing on the mock's generosity.
      const text = (sql.strings ?? []).join('?');
      const id = String(sql.values?.[0]);
      if (!/FROM "Session"[\s\S]*FOR UPDATE/.test(text) || !state.sessions.some((s) => s.id === id)) {
        return [];
      }
      state.operations.push('lock');
      const previous = state.locks.get(id) ?? Promise.resolve();
      let release!: () => void;
      const mine = new Promise<void>((resolve) => (release = resolve));
      state.locks.set(id, previous.then(() => mine));
      await previous;
      releases?.push(release);
      // The guard reads the locked row's name and link (lockSessionForSpeakerLinkSql).
      const locked = state.sessions.find((s) => s.id === id)!;
      return [{ id, speakerName: locked.speakerName, speakerClerkUserId: locked.speakerClerkUserId }];
    },
  });
  const root = makeClient(null) as ReturnType<typeof makeClient> & {
    $transaction: (cb: (tx: unknown) => Promise<unknown>) => Promise<unknown>;
  };
  root.$transaction = async (cb) => {
    const releases: Array<() => void> = [];
    const snapshot = structuredClone({ sessions: state.sessions, speakers: state.speakers, audits: state.audits });
    try {
      return await cb(makeClient(releases));
    } catch (error) {
      state.sessions = snapshot.sessions;
      state.speakers = snapshot.speakers;
      state.audits = snapshot.audits;
      throw error;
    } finally {
      for (const release of releases) release();
    }
  };
  return root;
});

vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn(), requireAdmin: vi.fn() }));
// update_session's room/time placement check talks to the database; these tests cover speaker sync.
vi.mock('@/lib/schedule-service', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/schedule-service')>('@/lib/schedule-service');
  return { ...actual, assertSessionRoomPlacement: vi.fn().mockResolvedValue([]), validateSessionRelations: vi.fn() };
});

import {
  createSpeakerTool,
  unlinkSpeakerFromSessionTool,
} from '@/lib/mcp-tools/session-speaker-tools';
import { BY_NAME, MCP_TOOLS, toolsForRole } from '@/lib/mcp-tools/registry';
import { updateSpeaker, updateSession as mcpUpdateSession } from '@/lib/mcp-tools/handlers';
import { authorizeToolCall, type McpAuthContext } from '@/lib/mcp-acl';
import { handleMcpRequest } from '@/lib/mcp-server';
import { SPEAKER_FIELDS } from '@/lib/mcp-tools/handlers/speakers';
import { SESSION_PRIMARY_BEFORE_SELECT } from '@/lib/session-speakers';

async function receiptCall(name: string, args: Record<string, unknown>) {
  const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { ...ctxA, role: 'event_admin' });
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
}

const ctxA: McpAuthContext = { keyId: 'key_a', eventId: 'evt_a', scopes: ['mcp'], role: 'speaker_admin' };

function session(overrides: Partial<SessionRow> & { id: string }): SessionRow {
  return {
    eventId: 'evt_a',
    speakerName: null,
    speakerTitle: null,
    speakerCompany: null,
    speakerPhoto: null,
    speakerLinkedin: null,
    speakerBio: null,
    speakerClerkUserId: null,
    startTime: new Date('2027-04-08T14:00:00Z'),
    endTime: new Date('2027-04-08T15:00:00Z'),
    roomId: null,
    title: 'Session',
    sessionType: 'PANEL',
    capacityOverride: null,
    ...overrides,
  };
}

function speaker(overrides: Partial<SpeakerRow> & { id: string; sessionId: string; name: string }): SpeakerRow {
  return {
    title: null,
    company: null,
    imageUrl: null,
    linkedinUrl: null,
    bio: null,
    displayOrder: 0,
    clerkUserId: null,
    ...overrides,
  };
}

function submission(overrides: Partial<Submission> & { id: string }): Submission {
  return {
    eventId: 'evt_a',
    sessionId: null,
    status: 'ACCEPTED',
    firstName: 'Grace',
    lastName: 'Hopper',
    jobTitle: 'Rear Admiral',
    organization: 'US Navy',
    bio: 'Grace bio',
    photoUrl: 'https://cdn.example.com/grace.jpg',
    linkedinUrl: 'https://www.linkedin.com/in/grace',
    ...overrides,
  };
}

const create = (params: Record<string, unknown>, ctx: McpAuthContext = ctxA, eventId: string | null = 'evt_a') =>
  createSpeakerTool(params, ctx, eventId).then(value => 'businessResult' in value ? value.businessResult : value);
const unlink = (params: Record<string, unknown>, ctx: McpAuthContext = ctxA, eventId: string | null = 'evt_a') =>
  unlinkSpeakerFromSessionTool(params, ctx, eventId).then(value => 'businessResult' in value ? value.businessResult : value);

function rowsFor(sessionId: string) {
  return state.speakers
    .filter((r) => r.sessionId === sessionId)
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .map((r) => [r.name, r.displayOrder, r.clerkUserId]);
}

beforeEach(() => {
  state.sessions = [];
  state.speakers = [];
  state.submissions = [];
  state.audits = [];
  state.nextId = 0;
  state.failAudit = false;
  state.locks = new Map();
  state.operations = [];
});

describe('session speaker errors through handleMcpRequest', () => {
  it.each([
    ['invalid input', 'create_speaker', { sessionId: 'sess_1', name: 'Private Person', imageUrl: 'javascript:private-url' }, 'invalid_input', 422, 'invalid_input: Invalid session speaker input.'],
    ['missing session', 'create_speaker', { sessionId: 'missing-session', name: 'Private Person' }, 'not_found', 404, 'not_found: Session speaker resource not found.'],
    ['account-linked unlink', 'unlink_speaker_from_session', { sessionSpeakerId: 'r_linked' }, 'conflict', 409, 'conflict: The speaker change conflicts with the current session lineup.'],
    ['primary-speaker conflict', 'unlink_speaker_from_session', { sessionSpeakerId: 'r_primary' }, 'conflict', 409, 'conflict: The speaker change conflicts with the current session lineup.'],
    ['invalid unlink input', 'unlink_speaker_from_session', { sessionSpeakerId: '' }, 'invalid_input', 422, 'invalid_input: Invalid session speaker input.'],
    ['foreign speaker', 'unlink_speaker_from_session', { sessionSpeakerId: 'r_foreign' }, 'not_found', 404, 'not_found: Session speaker resource not found.'],
  ] as const)('preserves the public classification for %s without writing', async (_label, name, args, code, status, message) => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Private Primary' }), session({ id: 'sess_foreign', eventId: 'evt_b' }));
    state.speakers.push(
      speaker({ id: 'r_primary', sessionId: 'sess_1', name: 'Private Primary' }),
      speaker({ id: 'r_linked', sessionId: 'sess_1', name: 'Private Linked', clerkUserId: 'private-account' }),
      speaker({ id: 'r_foreign', sessionId: 'sess_foreign', name: 'Private Foreign' }),
    );
    const before = structuredClone({ sessions: state.sessions, speakers: state.speakers });
    const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctxA);
    expect(response.error).toEqual({ code: -32000, message, data: { code, status } });
    expect(response.result).toBeUndefined();
    expect(JSON.stringify(response)).not.toMatch(/Internal server error|Private|private-|missing-session|r_foreign/);
    expect({ sessions: state.sessions, speakers: state.speakers }).toEqual(before);
    expect(state.audits).toEqual([]);
  });

  it.each(['create_speaker', 'unlink_speaker_from_session'])('%s preserves internal_error after audit rollback', async name => {
    state.sessions.push(session({ id: 'sess_1' }));
    state.speakers.push(speaker({ id: 'r_panelist', sessionId: 'sess_1', name: 'Private Panelist' }));
    const before = structuredClone(state.speakers);
    state.failAudit = true;
    const args = name === 'create_speaker' ? { sessionId: 'sess_1', name: 'Private New' } : { sessionSpeakerId: 'r_panelist' };
    const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctxA);
    expect(response.error).toEqual({ code: -32000, message: 'internal_error: The speaker change could not be saved.', data: { code: 'internal_error', status: 500 } });
    expect(response.result).toBeUndefined();
    expect(JSON.stringify(response)).not.toMatch(/Internal server error|connection reset|Private/);
    expect(state.speakers).toEqual(before);
    expect(state.audits).toEqual([]);
  });
});

it('receipts both actual created speaker IDs with the requested person as the primary audit target (#224)', async () => {
  state.sessions.push(session({ id: 'sess_1', speakerName: 'Ada Lovelace' }));
  const result = await receiptCall('create_speaker', { sessionId: 'sess_1', name: 'Grace Hopper' });
  const fields = ['bio', 'clerkUserId', 'company', 'displayOrder', 'imageUrl', 'linkedinUrl', 'name', 'sessionId', 'title'];
  expect(result.receipt).toEqual({ auditId: 'audit-1', tool: 'create_speaker', at: '2026-12-01T00:00:00.000Z', changed: [
    { entityType: 'session_speaker', entityId: 'spk_1', fields }, { entityType: 'session_speaker', entityId: 'spk_2', fields },
  ] });
  expect(state.audits[0].entityId).toBe('spk_2');
  expect(result.id).toBe('spk_2');
  expect((await receiptCall('create_speaker', { sessionId: 'sess_1', name: 'Grace Hopper' })).receipt).toBeUndefined();
  const deleted = await receiptCall('unlink_speaker_from_session', { sessionSpeakerId: 'spk_2' });
  expect(deleted.receipt).toMatchObject({ auditId: 'audit-2', changed: [{ entityType: 'session_speaker', entityId: 'spk_2', fields: [] }] });
  expect(state.speakers.map(row => row.id)).toEqual(['spk_1']);
});

describe('AC1 create_speaker adds one person to a session', () => {
  it('copies an accepted CFP submission onto the session without changing the submission', async () => {
    state.sessions.push(session({ id: 'sess_1' }));
    state.submissions.push(submission({ id: 'cfp_1' }));
    const result = await create({ sessionId: 'sess_1', cfpSubmissionId: 'cfp_1' });
    expect(result).toMatchObject({
      created: true,
      sessionId: 'sess_1',
      name: 'Grace Hopper',
      title: 'Rear Admiral',
      company: 'US Navy',
      imageUrl: 'https://cdn.example.com/grace.jpg',
      linkedinUrl: 'https://www.linkedin.com/in/grace',
      bio: 'Grace bio',
      displayOrder: 0,
      clerkUserId: null,
    });
    expect(state.submissions[0]!.sessionId).toBeNull();
  });

  it('accepts explicit fields and appends after the last row', async () => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Ada Lovelace' }));
    state.speakers.push(
      speaker({ id: 'r_ada', sessionId: 'sess_1', name: 'Ada Lovelace', displayOrder: 0 }),
      speaker({ id: 'r_linus', sessionId: 'sess_1', name: 'Linus Torvalds', displayOrder: 4 }),
    );
    const result = await create({ sessionId: 'sess_1', name: '  Margaret   Hamilton ', company: 'MIT' });
    expect(result).toMatchObject({ name: 'Margaret Hamilton', company: 'MIT', displayOrder: 5, clerkUserId: null });
  });

  it('starts a lineup with the primary first, keeping the primary’s account link, when the first row is someone else', async () => {
    state.sessions.push(
      session({
        id: 'sess_1',
        speakerName: 'Ada Lovelace',
        speakerTitle: 'Moderator',
        speakerPhoto: 'https://cdn.example.com/ada.jpg',
        speakerClerkUserId: 'user_ada',
      }),
    );
    const result = await create({ sessionId: 'sess_1', name: 'Grace Hopper' });
    expect(result).toMatchObject({ name: 'Grace Hopper', displayOrder: 1, clerkUserId: null, primaryCreated: true });
    expect(rowsFor('sess_1')).toEqual([
      ['Ada Lovelace', 0, 'user_ada'],
      ['Grace Hopper', 1, null],
    ]);
    expect(state.speakers.find((r) => r.name === 'Ada Lovelace')).toMatchObject({
      title: 'Moderator',
      imageUrl: 'https://cdn.example.com/ada.jpg',
    });
  });

  it('creates a single, unlinked row when the first person added is the linked primary', async () => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Grace M. Hopper', speakerClerkUserId: 'user_grace' }));
    state.submissions.push(submission({ id: 'cfp_1' }));
    const result = await create({ sessionId: 'sess_1', cfpSubmissionId: 'cfp_1' });
    expect(result).toMatchObject({ primaryCreated: false, displayOrder: 0, clerkUserId: null });
    // The person added is never linked here; their next /profile visit links it.
    expect(rowsFor('sess_1')).toEqual([['Grace Hopper', 0, null]]);
    expect(state.sessions[0]!.speakerClerkUserId).toBe('user_grace');
  });

  it('also accepts a CONFIRMED submission and one already attached to this session', async () => {
    state.sessions.push(session({ id: 'sess_1' }));
    state.submissions.push(submission({ id: 'cfp_1', status: 'CONFIRMED', sessionId: 'sess_1' }));
    await expect(create({ sessionId: 'sess_1', cfpSubmissionId: 'cfp_1' })).resolves.toMatchObject({ created: true });
  });
});

describe('AC2 the same person is never added twice', () => {
  it('returns the existing row unchanged for a matching name, with no write and no audit', async () => {
    state.sessions.push(session({ id: 'sess_1' }));
    state.speakers.push(speaker({ id: 'r_mark', sessionId: 'sess_1', name: 'Mark R. Hinkle', title: 'Host' }));
    const result = await create({ sessionId: 'sess_1', name: 'mark  hinkle', title: 'Different' });
    expect(result).toMatchObject({ id: 'r_mark', created: false, title: 'Host' });
    expect(state.speakers).toHaveLength(1);
    expect(state.audits).toHaveLength(0);
  });

  it('serializes concurrent creates: duplicates make one row and different people get distinct orders', async () => {
    state.sessions.push(session({ id: 'sess_1' }));
    await Promise.all([
      create({ sessionId: 'sess_1', name: 'Grace Hopper' }),
      create({ sessionId: 'sess_1', name: 'Grace Hopper' }),
      create({ sessionId: 'sess_1', name: 'Linus Torvalds' }),
      create({ sessionId: 'sess_1', name: 'grace hopper' }),
    ]);
    const rows = rowsFor('sess_1');
    expect(rows.map((r) => r[0]).sort()).toEqual(['Grace Hopper', 'Linus Torvalds']);
    expect(new Set(rows.map((r) => r[1])).size).toBe(2);
    expect(state.audits).toHaveLength(2);
  });
});

describe('AC3 unlink_speaker_from_session removes one row', () => {
  beforeEach(() => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Ada Lovelace' }));
    state.speakers.push(
      speaker({ id: 'r_ada', sessionId: 'sess_1', name: 'Ada Lovelace', displayOrder: 0 }),
      speaker({ id: 'r_grace', sessionId: 'sess_1', name: 'Grace Hopper', displayOrder: 1 }),
      speaker({ id: 'r_linked', sessionId: 'sess_1', name: 'Linus Torvalds', displayOrder: 2, clerkUserId: 'user_linus' }),
    );
  });

  it('deletes a panelist row and audits the deleted fields', async () => {
    await expect(unlink({ sessionSpeakerId: 'r_grace' })).resolves.toEqual({
      dryRun: false,
      deleted: true,
      sessionSpeakerId: 'r_grace',
    });
    expect(state.speakers.map((r) => r.id)).toEqual(['r_ada', 'r_linked']);
    expect(state.audits).toEqual([
      expect.objectContaining({
        action: 'MCP_DELETE_SESSION_SPEAKER',
        entityType: 'session_speaker',
        entityId: 'r_grace',
        diff: expect.objectContaining({ deleted: expect.objectContaining({ name: 'Grace Hopper' }) }),
      }),
    ]);
  });

  it('returns deleted: false for an already-absent row, with no write and no audit', async () => {
    await expect(unlink({ sessionSpeakerId: 'r_gone' })).resolves.toMatchObject({ deleted: false, sessionSpeakerId: 'r_gone' });
    expect(state.speakers).toHaveLength(3);
    expect(state.audits).toHaveLength(0);
  });

  it('refuses a row linked to an account, so account links never change', async () => {
    await expect(unlink({ sessionSpeakerId: 'r_linked' })).rejects.toThrow(/^conflict: .*linked to an account/);
    expect(state.speakers).toHaveLength(3);
  });

  it("matches the primary the way create does, so a middle-initial primary's row is still refused", async () => {
    state.sessions[0]!.speakerName = 'Ada M. Lovelace';
    await expect(unlink({ sessionSpeakerId: 'r_ada' })).rejects.toThrow(/^conflict: .*primary speaker/);
    expect(state.speakers).toHaveLength(3);
  });

  it("refuses the primary's row while others remain, and allows it once it stands alone", async () => {
    await expect(unlink({ sessionSpeakerId: 'r_ada' })).rejects.toThrow(/^conflict: .*primary speaker/);
    state.speakers = state.speakers.filter((r) => r.id === 'r_ada');
    await expect(unlink({ sessionSpeakerId: 'r_ada' })).resolves.toMatchObject({ deleted: true });
  });
});

describe('AC4 both tools are speaker tier', () => {
  it('is listed for speaker admins and above and refused below', () => {
    for (const name of ['create_speaker', 'unlink_speaker_from_session']) {
      expect(toolsForRole('speaker_admin').map((t) => t.name)).toContain(name);
      expect(toolsForRole('event_admin').map((t) => t.name)).toContain(name);
      expect(toolsForRole(null).map((t) => t.name)).not.toContain(name);
      expect(MCP_TOOLS.find((t) => t.name === name)?.acl.minRole).toBe('speaker_admin');
    }
    const readOnly: McpAuthContext = { ...ctxA, role: null };
    expect(authorizeToolCall('speaker', readOnly, 'evt_a')).toMatchObject({ ok: false, code: -32003 });
  });
});

describe('AC5 invalid input writes nothing and returns a stable code', () => {
  beforeEach(() => {
    state.sessions.push(session({ id: 'sess_1' }), session({ id: 'sess_2' }));
    state.submissions.push(
      submission({ id: 'cfp_declined', status: 'DECLINED' }),
      submission({ id: 'cfp_elsewhere', sessionId: 'sess_2' }),
    );
  });

  it.each([
    ['an empty name', { sessionId: 'sess_1', name: '   ' }, /^invalid_input: /],
    ['both sources', { sessionId: 'sess_1', cfpSubmissionId: 'cfp_declined', name: 'Grace' }, /^invalid_input: .*not both/],
    ['neither source', { sessionId: 'sess_1' }, /^invalid_input: .*cfpSubmissionId or a name/],
    ['a non-accepted submission', { sessionId: 'sess_1', cfpSubmissionId: 'cfp_declined' }, /^invalid_input: .*DECLINED/],
    ['a submission attached elsewhere', { sessionId: 'sess_1', cfpSubmissionId: 'cfp_elsewhere' }, /^conflict: /],
    ['an unknown session', { sessionId: 'sess_nope', name: 'Grace' }, /^not_found: /],
    ['an unknown submission', { sessionId: 'sess_1', cfpSubmissionId: 'cfp_nope' }, /^not_found: /],
    ['an unsafe photo URL', { sessionId: 'sess_1', name: 'Grace', imageUrl: 'javascript:alert(1)' }, /^invalid_input: /],
    ['a non-boolean dryRun', { sessionId: 'sess_1', name: 'Grace', dryRun: 'yes' }, /^invalid_input: /],
  ])('refuses %s', async (_label, params, expected) => {
    await expect(create(params)).rejects.toThrow(expected);
    expect(state.speakers).toEqual([]);
    expect(state.audits).toEqual([]);
  });
});

describe('AC6 dryRun and audit', () => {
  it('dryRun validates and reports the rows it would create, writing nothing', async () => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Ada Lovelace' }));
    const result = await create({ sessionId: 'sess_1', name: 'Grace Hopper', dryRun: true });
    expect(result).toMatchObject({
      dryRun: true,
      wouldCreate: { name: 'Grace Hopper', displayOrder: 1, clerkUserId: null },
      wouldCreatePrimary: { name: 'Ada Lovelace', displayOrder: 0 },
    });
    expect(state.speakers).toEqual([]);
    expect(state.audits).toEqual([]);
  });

  it('dryRun on unlink reports the row and deletes nothing', async () => {
    state.sessions.push(session({ id: 'sess_1' }));
    state.speakers.push(speaker({ id: 'r_grace', sessionId: 'sess_1', name: 'Grace Hopper' }));
    await expect(unlink({ sessionSpeakerId: 'r_grace', dryRun: true })).resolves.toMatchObject({
      dryRun: true,
      wouldDelete: { id: 'r_grace', name: 'Grace Hopper' },
    });
    expect(state.speakers).toHaveLength(1);
    expect(state.audits).toEqual([]);
  });

  it('a successful create writes exactly one audit row in the same transaction', async () => {
    state.sessions.push(session({ id: 'sess_1' }));
    const result = (await create({ sessionId: 'sess_1', name: 'Grace Hopper' })) as { id: string };
    expect(state.audits).toEqual([
      expect.objectContaining({ action: 'MCP_CREATE_SESSION_SPEAKER', entityType: 'session_speaker', entityId: result.id }),
    ]);
  });

  it('an audit failure rolls the row back and returns internal_error without the raw error', async () => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Ada Lovelace' }));
    state.failAudit = true;
    const failure = create({ sessionId: 'sess_1', name: 'Grace Hopper' });
    await expect(failure).rejects.toThrow(/^internal_error: /);
    await expect(failure).rejects.not.toThrow(/connection reset/);
    expect(state.speakers).toEqual([]);
  });
});

describe('AC7 an event-scoped key cannot reach another event', () => {
  beforeEach(() => {
    state.sessions.push(session({ id: 'sess_a' }), session({ id: 'sess_b', eventId: 'evt_b' }));
    state.submissions.push(submission({ id: 'cfp_b', eventId: 'evt_b' }));
    state.speakers.push(speaker({ id: 'r_b', sessionId: 'sess_b', name: 'Grace Hopper' }));
  });

  it("reports another event's session, submission, and speaker row as not_found", async () => {
    await expect(create({ sessionId: 'sess_b', name: 'Linus' })).rejects.toThrow(/^not_found: /);
    await expect(create({ sessionId: 'sess_a', cfpSubmissionId: 'cfp_b' })).rejects.toThrow(/^not_found: /);
    await expect(unlink({ sessionSpeakerId: 'r_b' })).rejects.toThrow(/^not_found: /);
    expect(state.speakers.map((r) => r.id)).toEqual(['r_b']);
  });

  it('refuses a different eventId before the handler runs', () => {
    expect(authorizeToolCall('speaker', ctxA, 'evt_b')).toMatchObject({ ok: false });
  });
});

describe('AC8 existing tools are unchanged', () => {
  it('keeps update_speaker and the CFP tools registered at the speaker tier', () => {
    const speakerTools = toolsForRole('speaker_admin').map((t) => t.name);
    expect(speakerTools).toEqual(
      expect.arrayContaining(['update_speaker', 'list_cfp_submissions', 'set_cfp_status']),
    );
  });

  it('never links an account to the person it adds', async () => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Ada Lovelace', speakerClerkUserId: 'user_ada' }));
    state.speakers.push(speaker({ id: 'r_ada', sessionId: 'sess_1', name: 'Ada Lovelace', clerkUserId: 'user_ada' }));
    const result = await create({ sessionId: 'sess_1', name: 'Grace Hopper' });
    expect(result).toMatchObject({ clerkUserId: null });
    expect(state.sessions[0]!.speakerClerkUserId).toBe('user_ada');
  });
});

describe('primary edits through update_speaker and update_session keep the lineup in step', () => {
  beforeEach(() => {
    state.sessions.push(
      session({ id: 'sess_1', speakerName: 'Ada Lovelace', speakerTitle: 'Moderator', speakerClerkUserId: 'user_ada' }),
      session({ id: 'sess_flat', speakerName: 'Solo Speaker' }),
    );
    state.speakers.push(
      speaker({ id: 'r_ada', sessionId: 'sess_1', name: 'Ada Lovelace', title: 'Moderator', clerkUserId: 'user_ada' }),
      speaker({ id: 'r_grace', sessionId: 'sess_1', name: 'Grace Hopper', displayOrder: 1, title: 'Rear Admiral' }),
    );
  });

  it('a field-only update_speaker updates the primary row under the lock and leaves panelists alone', async () => {
    await updateSpeaker({ sessionId: 'sess_1', speakerTitle: 'Host', speakerCompany: 'Analytical Engines' }, ctxA);
    expect(state.speakers.find((r) => r.id === 'r_ada')).toMatchObject({
      name: 'Ada Lovelace',
      title: 'Host',
      company: 'Analytical Engines',
      displayOrder: 0,
      clerkUserId: 'user_ada',
    });
    expect(state.speakers.find((r) => r.id === 'r_grace')).toMatchObject({ title: 'Rear Admiral', displayOrder: 1 });
  });

  it('renaming the primary through update_speaker renames its row and drops the old link', async () => {
    await updateSpeaker({ sessionId: 'sess_1', speakerName: 'Jordan Chen' }, ctxA);
    expect(state.speakers.find((r) => r.id === 'r_ada')).toMatchObject({ name: 'Jordan Chen', clerkUserId: null });
    expect(state.sessions[0]!.speakerClerkUserId).toBeNull();
  });

  it('refuses to rename the primary to someone already on the lineup, rolling back the session write', async () => {
    await expect(updateSpeaker({ sessionId: 'sess_1', speakerName: 'grace  HOPPER' }, ctxA)).rejects.toThrow(
      /^conflict: .*already on this session's lineup/,
    );
    expect(state.sessions[0]).toMatchObject({ speakerName: 'Ada Lovelace', speakerClerkUserId: 'user_ada' });
    expect(state.speakers.map((r) => r.name)).toEqual(['Ada Lovelace', 'Grace Hopper']);
  });

  it('keeps the link on a field-only edit when the flat name differs from the row only by a middle initial', async () => {
    state.sessions[0]!.speakerName = 'Ada M. Lovelace';
    await updateSpeaker({ sessionId: 'sess_1', speakerTitle: 'Host' }, ctxA);
    expect(state.speakers.find((r) => r.id === 'r_ada')).toMatchObject({ title: 'Host', clerkUserId: 'user_ada' });
  });

  it("clearing the primary's name takes their row off the lineup and keeps the panelists", async () => {
    await updateSpeaker({ sessionId: 'sess_1', speakerName: '' }, ctxA);
    expect(state.speakers.map((r) => r.id)).toEqual(['r_grace']);
    expect(state.sessions[0]).toMatchObject({ speakerName: '', speakerClerkUserId: null });
    await updateSpeaker({ sessionId: 'sess_flat', speakerName: '' }, ctxA);
    expect(state.speakers.map((r) => r.id)).toEqual(['r_grace']);
  });

  it('setting the primary again after clearing it puts them back at the top of the lineup', async () => {
    await updateSpeaker({ sessionId: 'sess_1', speakerName: '' }, ctxA);
    await updateSpeaker({ sessionId: 'sess_1', speakerName: 'Ada Lovelace', speakerTitle: 'Host' }, ctxA);
    const lineup = state.speakers
      .filter((r) => r.sessionId === 'sess_1')
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((r) => [r.name, r.title]);
    expect(lineup).toEqual([
      ['Ada Lovelace', 'Host'],
      ['Grace Hopper', 'Rear Admiral'],
    ]);
    await updateSpeaker({ sessionId: 'sess_flat', speakerName: '' }, ctxA);
    await updateSpeaker({ sessionId: 'sess_flat', speakerName: 'Solo Speaker' }, ctxA);
    expect(state.speakers.filter((r) => r.sessionId === 'sess_flat')).toEqual([]);
  });

  it('leaves a combined-label lineup alone when the label itself is unchanged', async () => {
    state.sessions.push(session({ id: 'sess_label', speakerName: 'Ada Lovelace & Grace Hopper' }));
    state.speakers.push(
      speaker({ id: 'r_l_ada', sessionId: 'sess_label', name: 'Ada Lovelace', displayOrder: 0 }),
      speaker({ id: 'r_l_grace', sessionId: 'sess_label', name: 'Grace Hopper', displayOrder: 1 }),
    );
    await updateSpeaker({ sessionId: 'sess_label', speakerTitle: 'Panel' }, ctxA);
    expect(state.speakers.filter((r) => r.sessionId === 'sess_label').map((r) => r.id)).toEqual(['r_l_ada', 'r_l_grace']);
  });

  it('update_session with speaker fields syncs too; a flat-only session gets no rows', async () => {
    await mcpUpdateSession({ sessionId: 'sess_1', speakerBio: 'Ada bio' }, ctxA);
    expect(state.speakers.find((r) => r.id === 'r_ada')).toMatchObject({ bio: 'Ada bio' });
    await updateSpeaker({ sessionId: 'sess_flat', speakerTitle: 'CTO' }, ctxA);
    expect(state.speakers.filter((r) => r.sessionId === 'sess_flat')).toEqual([]);
  });
});


describe('strict rename and synchronized field coverage (#726)', () => {
  beforeEach(() => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Alex Rivera', speakerClerkUserId: 'private-owner' }));
    state.speakers.push(
      speaker({ id: 'primary', sessionId: 'sess_1', name: 'Alex Rivera', displayOrder: 7, clerkUserId: 'private-owner' }),
      speaker({ id: 'other', sessionId: 'sess_1', name: 'Alex R. Rivera', displayOrder: 9, title: 'Other title' }),
    );
  });
  it.each(['update_speaker', 'update_session'])('%s reports a useful private-safe strict rename collision and rolls back', async (name) => {
    const before = structuredClone({ sessions: state.sessions, speakers: state.speakers });
    const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name, arguments: { sessionId: 'sess_1', speakerName: 'Alex R. Rivera', speakerTitle: 'Must roll back' },
    } }, { ...ctxA, role: 'event_admin' });
    expect(response.error).toEqual({ code: -32000, data: { code: 'conflict', status: 409 },
      message: 'conflict: This speaker is already on the session lineup. Remove that row before making them the primary speaker.' });
    expect(response.result).toBeUndefined();
    expect(JSON.stringify(response)).not.toMatch(/Alex|private-owner|sess_1/);
    expect({ sessions: state.sessions, speakers: state.speakers }).toEqual(before);
    expect(state.audits).toEqual([]);
  });
  it('does not capture a loose-only row when a different strict primary identity is set', async () => {
    state.speakers = state.speakers.filter((row) => row.id === 'other');
    const other = structuredClone(state.speakers[0]);
    await updateSpeaker({ sessionId: 'sess_1', speakerName: 'Alex B. Rivera' }, ctxA);
    expect(state.speakers.find((row) => row.id === 'other')).toEqual(other);
    expect(rowsFor('sess_1')).toEqual([['Alex B. Rivera', 0, null], ['Alex R. Rivera', 9, null]]);
  });
  it('does not carry imported profile fields or an account link across a strict rename with the same loose key', async () => {
    state.speakers = state.speakers.filter((row) => row.id === 'primary');
    state.speakers[0]!.bio = 'Previous person biography';
    await updateSpeaker({ sessionId: 'sess_1', speakerName: 'Alex B. Rivera' }, ctxA);
    expect(state.speakers).toEqual([speaker({ id: 'primary', sessionId: 'sess_1', name: 'Alex B. Rivera', displayOrder: 7 })]);
    expect(state.sessions[0]).toMatchObject({ speakerName: 'Alex B. Rivera', speakerClerkUserId: null });
  });
  it('requires every MCP speaker field except the session-owned X handle in the before selection', () => {
    type Synced = Exclude<keyof typeof SPEAKER_FIELDS, 'speakerXHandle'>;
    expectTypeOf<keyof typeof SESSION_PRIMARY_BEFORE_SELECT>().toEqualTypeOf<Synced>();
    expect(Object.keys(SESSION_PRIMARY_BEFORE_SELECT).sort())
      .toEqual(Object.keys(SPEAKER_FIELDS).filter((key) => key !== 'speakerXHandle').sort());
  });
  it.each(Object.keys(SPEAKER_FIELDS).filter((key) => key !== 'speakerXHandle'))('%s locks and selects its prior value before writing and synchronizing', async (field) => {
    const rowField = { speakerName: 'name', speakerTitle: 'title', speakerCompany: 'company', speakerBio: 'bio',
      speakerPhoto: 'imageUrl', speakerLinkedin: 'linkedinUrl' }[field];
    expect(rowField).toBeDefined();
    const before = structuredClone(state.speakers);
    const value = field === 'speakerName' ? '  ALEX  Rivera ' : 'https://example.org/current';
    await updateSpeaker({ sessionId: 'sess_1', [field]: value }, ctxA);
    expect(state.sessions[0]).toMatchObject({ [field]: value });
    expect(state.speakers).toEqual([{ ...before[0], [rowField!]: field === 'speakerName' ? value.trim() : value }, before[1]]);
    const lock = state.operations.indexOf('lock');
    const read = state.operations.findIndex((op) => op.startsWith('tx:read:') && op.split(':')[2]!.split(',').includes(field));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(read).toBeGreaterThan(lock);
    expect(state.operations.indexOf('tx:write')).toBeGreaterThan(read);
    expect(state.operations).not.toContain('root:write');
  });
  it.each([['speakerXHandle', updateSpeaker], ['title', mcpUpdateSession]] as const)('%s stays session-owned without lock, prior-row read or sync', async (field, save) => {
    const before = structuredClone(state.speakers);
    await save({ sessionId: 'sess_1', [field]: 'Updated' }, ctxA);
    expect(state.sessions[0]).toMatchObject({ [field]: 'Updated' });
    expect(state.speakers).toEqual(before);
    expect(state.operations).toContain('root:write');
    expect(state.operations.some((op) => op === 'lock' || op.startsWith('tx:'))).toBe(false);
  });
});


describe('metadata-only strict primary identity (#778)', () => {
  it.each(['update_speaker', 'update_session'])('%s never captures foreign loose-only rows or returns their profiles or accounts', async (name) => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Alex Rivera', speakerClerkUserId: 'primary-account' }));
    state.speakers.push(
      speaker({ id: 'foreign', sessionId: 'sess_1', name: 'Alex R. Rivera', displayOrder: 7, clerkUserId: 'foreign-account',
        title: 'Imported title', company: 'Imported company', bio: 'Foreign biography', imageUrl: 'https://example.org/foreign.jpg',
        linkedinUrl: 'https://example.org/foreign' }),
      speaker({ id: 'panelist', sessionId: 'sess_1', name: 'Jordan Chen', displayOrder: 9, clerkUserId: 'panelist-account' }),
    );
    const before = structuredClone(state.speakers);
    for (const link of ['primary-account', null]) {
      state.sessions[0]!.speakerClerkUserId = link;
      const result = await receiptCall(name, { sessionId: 'sess_1', speakerTitle: 'Host' });
      expect(state.speakers).toEqual(before);
      expect(state.sessions[0]).toMatchObject({ speakerName: 'Alex Rivera', speakerTitle: 'Host', speakerClerkUserId: link });
      expect(result).toMatchObject(name === 'update_speaker'
        ? { speakerName: 'Alex Rivera', speakerTitle: 'Host' } : { id: 'sess_1', title: 'Session' });
      expect(JSON.stringify(result)).not.toMatch(/foreign-account|panelist-account|Foreign biography|Imported|foreign\.jpg|Alex R\./);
    }
  });
  it.each(['update_speaker', 'update_session'])('%s prioritizes the strict row over an earlier loose row even with a shared account', async (name) => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Alex Rivera', speakerClerkUserId: 'primary-account' }));
    state.speakers.push(
      speaker({ id: 'legacy', sessionId: 'sess_1', name: 'Alex R. Rivera', displayOrder: 0, clerkUserId: 'primary-account', bio: 'Legacy biography' }),
      speaker({ id: 'primary', sessionId: 'sess_1', name: 'Alex Rivera', displayOrder: 7, clerkUserId: 'primary-account' }),
      speaker({ id: 'duplicate', sessionId: 'sess_1', name: ' ALEX  RIVERA ', displayOrder: 9 }),
    );
    const before = structuredClone(state.speakers);
    await receiptCall(name, { sessionId: 'sess_1', speakerTitle: 'Host' });
    expect(state.speakers).toEqual([before[0], { ...before[1], title: 'Host' }, before[2]]);
  });
  it.each(['update_speaker', 'update_session'])('%s keeps an explicitly linked legacy spelling unchanged on metadata-only saves', async (name) => {
    state.sessions.push(session({ id: 'sess_1', speakerName: 'Alex Rivera', speakerClerkUserId: 'primary-account' }));
    state.speakers.push(speaker({ id: 'legacy', sessionId: 'sess_1', name: 'Alex R. Rivera', displayOrder: 7,
      clerkUserId: 'primary-account', bio: 'Owned biography' }));
    const before = structuredClone(state.speakers);
    await receiptCall(name, { sessionId: 'sess_1', speakerTitle: 'Host' });
    expect(state.speakers).toEqual([{ ...before[0], title: 'Host' }]);
  });
});


it.each(['update_speaker', 'update_session'])('%s renames away from a legacy row only with exact shared account ownership', async (name) => {
  for (const shared of [false, true]) {
    state.sessions = [session({ id: 'sess_1', speakerName: 'Ada Lovelace', speakerClerkUserId: 'primary-account' })];
    const foreign = speaker({ id: 'legacy', sessionId: 'sess_1', name: 'Ada B. Lovelace', displayOrder: 7,
      clerkUserId: shared ? 'primary-account' : 'foreign-account', bio: 'Previous biography' });
    state.speakers = [structuredClone(foreign)];
    const result = await receiptCall(name, { sessionId: 'sess_1', speakerName: 'Grace Hopper' });
    expect(state.speakers).toEqual(shared ? [{ ...foreign, name: 'Grace Hopper', clerkUserId: null, bio: null }]
      : [foreign, expect.objectContaining({ name: 'Grace Hopper', displayOrder: 0, clerkUserId: null, bio: null })]);
    expect(JSON.stringify(result)).not.toMatch(/foreign-account|primary-account|Previous biography/);
  }
});
it.each(['update_speaker', 'update_session', 'create_speaker', 'unlink_speaker_from_session'])('%s maps every typed service code and fails closed for future codes', async (name) => {
  const { SessionSpeakerServiceError } = await import('@/lib/session-speaker-service');
  const tool = BY_NAME.get(name)!;
  for (const [code, status, message] of [
    ['not_found', 404, 'Session speaker resource not found.'], ['invalid_input', 422, 'Invalid session speaker input.'],
    ['conflict', 409, name.startsWith('update_') ? 'This speaker is already on the session lineup. Remove that row before making them the primary speaker.' : 'The speaker change conflicts with the current session lineup.'],
    ['internal_error', 500, 'The speaker change could not be saved.'], ['future_code', 500, 'Internal server error'],
  ] as const) {
    const handler = vi.spyOn(tool, 'handler').mockRejectedValueOnce(new SessionSpeakerServiceError(code as 'conflict', 'Private account and database detail'));
    try {
      const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { sessionId: 'sess_1' } } }, { ...ctxA, role: 'event_admin' });
      expect(response.error).toEqual(code === 'future_code' ? { code: -32000, message } : { code: -32000, message: `${code}: ${message}`, data: { code, status } });
      expect(response.result).toBeUndefined();
    } finally { handler.mockRestore(); }
  }
});
it('ignores inherited names and prototype-shaped patches while recognizing every own speaker field', async () => {
  const { touchesSessionSpeakerFields, writeSessionPrimaryWithLineupSync } = await import('@/lib/session-speaker-service');
  for (const patch of [{ constructor: 'x' }, { toString: 'x' }, JSON.parse('{"__proto__":{"speakerName":"Ada"}}'), Object.create({ speakerName: 'Ada' })]) {
    expect(touchesSessionSpeakerFields(patch)).toBe(false);
    state.operations = [];
    await writeSessionPrimaryWithLineupSync('sess_1', undefined, patch, async () => 'saved');
    expect(state.operations).toEqual([]);
  }
  for (const field of Object.keys(SESSION_PRIMARY_BEFORE_SELECT)) expect(touchesSessionSpeakerFields({ [field]: null })).toBe(true);
});

it.each(['update_speaker', 'update_session'])('%s clears only an exact or account-proven departing identity', async (name) => {
  for (const shared of [false, true]) {
    state.sessions = [session({ id: 'sess_1', speakerName: 'Ada Lovelace', speakerClerkUserId: 'primary-account' })];
    const row = speaker({ id: 'legacy', sessionId: 'sess_1', name: 'Ada B. Lovelace', displayOrder: 7, clerkUserId: shared ? 'primary-account' : 'foreign-account' });
    state.speakers = [structuredClone(row)];
    await receiptCall(name, { sessionId: 'sess_1', speakerName: '' });
    expect(state.speakers).toEqual(shared ? [] : [row]);
    expect(state.sessions[0]?.speakerClerkUserId).toBeNull();
  }
});
