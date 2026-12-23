/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdentityResolution } from '@/lib/identity/types';

const fixture = vi.hoisted(() => {
  const state = {
    room: null as Record<string, unknown> | null,
    booth: null as Record<string, unknown> | null,
    audits: [] as unknown[],
    membership: null as { id: string; role: 'OWNER' | 'ADMIN'; userId: string; status: string } | null,
  };
  const calls: string[] = [];
  const resolveActor = vi.fn<() => Promise<IdentityResolution>>();
  function model(entity: 'room' | 'booth') {
    return {
      findFirst: vi.fn(async ({ where }) => {
        calls.push(`${entity}.findFirst`);
        return state[entity]?.id === where.id ? { ...state[entity] } : null;
      }),
      update: vi.fn(async ({ where, data }) => {
        calls.push(`${entity}.update`);
        if (state[entity]?.id !== where.id) throw new Error('Fixture row missing');
        state[entity] = { ...state[entity], ...data };
        return { ...state[entity] };
      }),
      delete: vi.fn(async ({ where }) => {
        calls.push(`${entity}.delete`);
        if (state[entity]?.id !== where.id) throw new Error('Fixture row missing');
        const old = state[entity]; state[entity] = null; return old;
      }),
    };
  }
  const room = model('room'); const venueBooth = model('booth');
  const tx = {
    room: model('room'),
    $queryRaw: vi.fn(async () => { calls.push('tx.lock'); return []; }),
    auditLog: { create: vi.fn(async ({ data }) => { calls.push('tx.audit'); state.audits.push(data); return data; }) },
  };
  const db = {
    room, venueBooth,
    event: { count: vi.fn(async () => { calls.push('demo.eventCount'); return 1; }) },
    eventMember: {
      findFirst: vi.fn(async ({ where }) => {
        calls.push('membership.read');
        return where.eventId === 'event-a' && where.status === 'ACTIVE' ? state.membership : null;
      }),
    },
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => {
      calls.push('transaction'); return work(tx);
    }),
  };
  return { state, calls, resolveActor, db, tx, log: vi.fn() };
});

vi.mock('@/lib/db', () => ({ prisma: fixture.db }));
vi.mock('@/lib/identity/provider', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/identity/provider')>(),
  isIdentityProviderConfigured: () => true,
  getIdentityProvider: () => ({ isConfigured: () => true, resolveActor: fixture.resolveActor }),
}));
vi.mock('next/navigation', async importOriginal => ({
  ...await importOriginal<typeof import('next/navigation')>(),
  redirect: (path: string) => { throw new Error(`NEXT_REDIRECT:${path}`); },
}));
vi.mock('@/lib/logger', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/logger')>(),
  createLogger: () => ({ error: fixture.log }),
}));
vi.mock('@/lib/event-permission', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/event-permission')>();
  return { ...actual, requireEventPermission: vi.fn(actual.requireEventPermission) };
});
vi.mock('@/lib/demo-mode-session-server', () => ({
  readDemoSessionCookies: async () => ({ active: true }),
}));

import * as actions from '@/app/(admin)/organizer/venues/actions';
import { requireEventPermission } from '@/lib/event-permission';
import { requireEventMemberAction } from '@/lib/event-member';
import { requireAdminOrDemoSessionForOrganizerHome } from '@/lib/auth';

function identity(role: string): IdentityResolution {
  return { status: 'ok', subject: 'fixture-actor', actor: {
    id: 'fixture-actor', role, email: undefined, verifiedEmails: [],
    firstName: null, lastName: null, imageUrl: null,
  } };
}
const cases = [
  { name: 'updateRoom', run: (id: string) => actions.updateRoom({ id, name: 'Changed' }),
    changed: () => expect(fixture.state.room?.name).toBe('Changed'), error: 'Failed to update room' },
  { name: 'deleteRoom', run: actions.deleteRoom,
    changed: () => expect(fixture.state.room).toBeNull(), error: 'NEXT_REDIRECT:/unauthorized' },
  { name: 'updateVenueBoothAction', run: (id: string) => actions.updateVenueBoothAction({ id, boothNumber: 'B-2', sizeLabel: 'Large' }),
    changed: () => expect(fixture.state.booth).toMatchObject({ boothNumber: 'B-2', sizeLabel: 'Large' }), error: 'NEXT_REDIRECT:/unauthorized' },
  { name: 'deleteVenueBoothAction', run: actions.deleteVenueBoothAction,
    changed: () => expect(fixture.state.booth).toBeNull(), error: 'NEXT_REDIRECT:/unauthorized' },
  { name: 'setVenueBoothArchivedAction', run: (id: string) => actions.setVenueBoothArchivedAction(id, true),
    changed: () => expect(fixture.state.booth?.archived).toBe(true), error: 'NEXT_REDIRECT:/unauthorized' },
];
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireEventPermission).mockReset();
  fixture.calls.length = 0;
  fixture.state.room = { id: 'shared', venueId: 'venue', name: 'Original', roomType: 'BREAKOUT', capacity: null, softCapacity: null };
  fixture.state.booth = { id: 'shared', layoutId: 'layout', boothNumber: 'B-1', sizeLabel: 'Small', archived: false };
  fixture.state.audits = [];
  fixture.state.membership = null;
  fixture.resolveActor.mockResolvedValue(identity('attendee'));
});

describe.each(cases)('$name shared-resource authorization (#430)', ({ run, changed, error }) => {
  it.each(['non-admin', 'event-owner', 'event-admin', 'demo-visitor'] as const)('denies %s before lookup, validation or mutation without disclosing existence', async principal => {
    if (principal === 'event-owner' || principal === 'event-admin') {
      fixture.state.membership = { id: 'membership', role: principal === 'event-owner' ? 'OWNER' : 'ADMIN', userId: 'fixture-actor', status: 'ACTIVE' };
      // Prove this is an actual event-authorized principal through the production membership helper.
      expect(await requireEventMemberAction('event-a', 'event:manage')).toMatchObject({ kind: 'member', eventMemberRole: fixture.state.membership.role });
      expect(await requireEventMemberAction('event-b', 'event:manage')).toBeNull();
      fixture.calls.length = 0;
    }
    if (principal === 'demo-visitor') {
      fixture.resolveActor.mockResolvedValue({ status: 'unauthenticated' });
      expect(await requireAdminOrDemoSessionForOrganizerHome()).toEqual({ mode: 'demo', readOnly: true });
      fixture.calls.length = 0;
    }
    const before = structuredClone(fixture.state);
    const responses = [];
    for (const id of ['shared', 'missing', '']) responses.push(await run(id));
    expect(responses[0].success).toBe(false);
    expect(responses).toEqual([responses[0], responses[0], responses[0]]);
    if (principal !== 'demo-visitor') expect(responses[0]).toEqual({ success: false, error });
    expect(fixture.calls).toEqual([]);
    expect(fixture.state).toEqual(before);
  });

  it('allows the documented site admin and applies the requested change', async () => {
    fixture.resolveActor.mockResolvedValue(identity('admin'));
    expect(await run('shared')).toEqual({ success: true });
    changed();
  });

  it('keeps site-admin success independent of event permission resolution', async () => {
    fixture.resolveActor.mockResolvedValue(identity('admin'));
    // Regression seam: shared resources have no event to resolve. The ordinary tests above
    // execute real authorization; this fault proves that this action uses only the site path.
    vi.mocked(requireEventPermission).mockRejectedValueOnce(new Error('No owning event'));
    expect(await run('shared')).toEqual({ success: true });
    changed();
    expect(requireEventPermission).not.toHaveBeenCalled();
  });
});

it('keeps the room write and actor audit inside the existing transaction', async () => {
  fixture.resolveActor.mockResolvedValue(identity('admin'));
  expect(await actions.updateRoom({ id: 'shared', name: 'Changed' })).toEqual({ success: true });
  expect(fixture.calls).toEqual(['transaction', 'tx.lock', 'room.findFirst', 'room.update', 'tx.audit']);
  expect(fixture.db.room.findFirst).not.toHaveBeenCalled();
  expect(fixture.db.room.update).not.toHaveBeenCalled();
  expect(fixture.tx.room.update).toHaveBeenCalledOnce();
  expect(fixture.state.audits).toEqual([expect.objectContaining({
    actorType: 'HUMAN', actorId: 'fixture-actor', action: 'UPDATE_ROOM',
    entityId: 'shared', diff: { name: { before: 'Original', after: 'Changed' } },
  })]);
});
