/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoModeMutationError } from '@/lib/demo-mode-guard';
import { eventMemberAllows, type EventMemberAccess } from '@/lib/event-member';

const mocks = vi.hoisted(() => ({
  requireEventMemberAction: vi.fn(),
  assertNotDemoEvent: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  getOrganizerVolunteerProgram: vi.fn(),
  saveVolunteerProgram: vi.fn(),
  approveVolunteerWaiverVersion: vi.fn(),
  getOrganizerVolunteerProfile: vi.fn(),
  updateOrganizerVolunteerProfile: vi.fn(),
  grantVolunteerBenefit: vi.fn(),
  exportVolunteerRoster: vi.fn(),
  listVolunteerRoster: vi.fn(),
  createVolunteerWaiverDraft: vi.fn(),
  setVolunteerProfileStatus: vi.fn(),
  setVolunteerBenefitStatus: vi.fn(),
  selectCurrentVolunteerWaiverVersion: vi.fn(),
}));

vi.mock('@/lib/event-member', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-member')>();
  return {
    ...actual,
    requireEventMemberAction: mocks.requireEventMemberAction,
  };
});

vi.mock('@/lib/demo-mode-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/demo-mode-guard')>();
  return {
    ...actual,
    assertNotDemoEvent: mocks.assertNotDemoEvent,
  };
});

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
  },
}));

vi.mock('@/lib/volunteer-program-service', () => ({
  getOrganizerVolunteerProgram: mocks.getOrganizerVolunteerProgram,
  saveVolunteerProgram: mocks.saveVolunteerProgram,
  createVolunteerWaiverDraft: mocks.createVolunteerWaiverDraft,
  approveVolunteerWaiverVersion: mocks.approveVolunteerWaiverVersion,
  selectCurrentVolunteerWaiverVersion: mocks.selectCurrentVolunteerWaiverVersion,
  listVolunteerRoster: mocks.listVolunteerRoster,
  getOrganizerVolunteerProfile: mocks.getOrganizerVolunteerProfile,
  updateOrganizerVolunteerProfile: mocks.updateOrganizerVolunteerProfile,
  setVolunteerProfileStatus: mocks.setVolunteerProfileStatus,
  grantVolunteerBenefit: mocks.grantVolunteerBenefit,
  setVolunteerBenefitStatus: mocks.setVolunteerBenefitStatus,
  exportVolunteerRoster: mocks.exportVolunteerRoster,
}));

import {
  exportVolunteerRosterAction,
  getOrganizerVolunteerProfileAction,
  getOrganizerVolunteerProgramAction,
  grantVolunteerBenefitAction,
  listVolunteerRosterAction,
  saveVolunteerProgramAction,
  selectCurrentVolunteerWaiverVersionAction,
  setVolunteerBenefitStatusAction,
  setVolunteerProfileStatusAction,
  updateOrganizerVolunteerProfileAction,
  approveVolunteerWaiverVersionAction,
  createVolunteerWaiverDraftAction,
} from '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions';

const owner: EventMemberAccess = {
  kind: 'member',
  clerkUserId: 'owner_clerk',
  eventMemberRole: 'OWNER',
  memberId: 'member_owner',
};
const admin: EventMemberAccess = {
  kind: 'member',
  clerkUserId: 'admin_clerk',
  eventMemberRole: 'ADMIN',
  memberId: 'member_admin',
};
const reviewer: EventMemberAccess = {
  kind: 'member',
  clerkUserId: 'reviewer_clerk',
  eventMemberRole: 'REVIEWER',
  memberId: 'member_reviewer',
};
const globalAdmin: EventMemberAccess = {
  kind: 'global_admin',
  clerkUserId: 'global_clerk',
  eventMemberRole: null,
};

const storedProgram = {
  enabled: false,
  signupOpen: false,
  deadline: new Date('2027-06-01T15:00:00.000Z'),
  intro: '',
  eligibility: '',
  interests: [],
  benefits: [],
  waiverRequired: false,
  currentWaiverVersionId: null,
  persisted: true,
  versions: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireEventMemberAction.mockResolvedValue(owner);
  mocks.assertNotDemoEvent.mockResolvedValue(undefined);
  mocks.eventFindUnique.mockResolvedValue({ slug: 'summit' });
  mocks.getOrganizerVolunteerProgram.mockResolvedValue({
    ok: true,
    value: storedProgram,
  });
  mocks.saveVolunteerProgram.mockResolvedValue({
    ok: true,
    value: storedProgram,
  });
  mocks.listVolunteerRoster.mockResolvedValue({
    ok: true,
    value: { page: 1, pageSize: 50, total: 0, profiles: [] },
  });
});

describe('event:manage seam', () => {
  it('allows owners, admins, and global admins and denies reviewers and outsiders', () => {
    expect(eventMemberAllows(owner, 'event:manage')).toBe(true);
    expect(eventMemberAllows(admin, 'event:manage')).toBe(true);
    expect(eventMemberAllows(globalAdmin, 'event:manage')).toBe(true);
    expect(eventMemberAllows(reviewer, 'event:manage')).toBe(false);
    expect(eventMemberAllows(null, 'event:manage')).toBe(false);
  });
});

describe('organizer volunteer program actions', () => {
  it.each([
    ['owner', owner],
    ['admin', admin],
    ['global admin', globalAdmin],
  ] as const)('saves as the %s actor and revalidates after success', async (_label, access) => {
    mocks.requireEventMemberAction.mockResolvedValue(access);

    const result = await saveVolunteerProgramAction('event_1', {
      enabled: false,
      actorId: 'forged',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.deadline).toBe('2027-06-01T15:00:00.000Z');
    expect(result.value.interests).toEqual([]);
    expect(result.value.benefits).toEqual([]);
    expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
      'event_1',
      'event:manage',
    );
    expect(mocks.saveVolunteerProgram).toHaveBeenCalledWith(
      'event_1',
      { enabled: false, actorId: 'forged' },
      { id: access.clerkUserId },
    );
    expect(mocks.saveVolunteerProgram.mock.calls[0]).toHaveLength(3);
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/events/summit/volunteers');
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      '/organizer/events/summit/volunteers',
    );
  });

  it('fail-closes a reviewer and an outsider before demo checks or program reads', async () => {
    for (const access of [null, reviewer]) {
      vi.clearAllMocks();
      mocks.requireEventMemberAction.mockImplementation(async () => {
        if (access && eventMemberAllows(access, 'event:manage')) return access;
        return null;
      });

      const result = await getOrganizerVolunteerProfileAction(
        'event_1',
        'profile_1',
      );

      expect(result).toEqual({
        ok: false,
        code: 'forbidden',
        message:
          'You do not have permission to manage volunteer interest for this event.',
      });
      expect(mocks.assertNotDemoEvent).not.toHaveBeenCalled();
      expect(mocks.getOrganizerVolunteerProfile).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    }
  });

  it('ignores a forged actor and keeps the server actor on profile updates', async () => {
    mocks.updateOrganizerVolunteerProfile.mockResolvedValue({
      ok: true,
      value: { id: 'profile_1' },
    });

    await updateOrganizerVolunteerProfileAction('event_1', 'profile_1', {
      name: 'Ada Lovelace',
      actorId: 'forged',
    });

    expect(mocks.updateOrganizerVolunteerProfile).toHaveBeenCalledWith(
      'event_1',
      'profile_1',
      { name: 'Ada Lovelace', actorId: 'forged' },
      { id: 'owner_clerk' },
    );
  });

  it('does not revalidate when a cross-event profile, version, benefit, or export is rejected', async () => {
    const missing = {
      ok: false as const,
      code: 'not_found',
      message: 'Not found for this event.',
    };
    mocks.getOrganizerVolunteerProfile.mockResolvedValue(missing);
    mocks.approveVolunteerWaiverVersion.mockResolvedValue(missing);
    mocks.grantVolunteerBenefit.mockResolvedValue(missing);
    mocks.exportVolunteerRoster.mockResolvedValue(missing);

    const profile = await getOrganizerVolunteerProfileAction('event_1', 'other_profile');
    const version = await approveVolunteerWaiverVersionAction('event_1', 'other_version');
    const benefit = await grantVolunteerBenefitAction(
      'event_1',
      'other_profile',
      'general-conference-pass',
    );
    const exported = await exportVolunteerRosterAction('event_1', { search: 'ada' });

    expect(profile).toEqual(missing);
    expect(version).toEqual(missing);
    expect(benefit).toEqual(missing);
    expect(exported).toEqual(missing);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('returns the service CSV unchanged and does not widen the export query', async () => {
    const query = {
      search: 'ada',
      status: 'INTERESTED',
      interestId: 'check-in',
      page: 2,
      pageSize: 25,
    };
    const csv = '"=1+1","\t+cmd","\r-x"," @sum","\n+hidden"\n';
    mocks.exportVolunteerRoster.mockResolvedValue({
      ok: true,
      value: { csv, rowCount: 1 },
    });

    const result = await exportVolunteerRosterAction('event_1', query);

    expect(mocks.exportVolunteerRoster).toHaveBeenCalledWith(
      'event_1',
      query,
      { id: 'owner_clerk' },
    );
    expect(mocks.exportVolunteerRoster.mock.calls[0]).toHaveLength(3);
    expect(result).toEqual({ ok: true, value: { csv, rowCount: 1 } });
    expect(mocks.assertNotDemoEvent).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('surfaces the export row limit instead of a partial file', async () => {
    mocks.exportVolunteerRoster.mockResolvedValue({
      ok: false,
      code: 'export_limit',
      message:
        'Roster export is limited to 10000 rows. Narrow the filters and try again.',
    });

    const result = await exportVolunteerRosterAction('event_1', { search: 'a' });

    expect(result).toEqual({
      ok: false,
      code: 'export_limit',
      message:
        'Roster export is limited to 10000 rows. Narrow the filters and try again.',
    });
    expect(result).not.toHaveProperty('value');
  });

  it('blocks demo writes before the service and still allows an authorized roster read', async () => {
    mocks.assertNotDemoEvent.mockRejectedValueOnce(new DemoModeMutationError());
    const denied = await saveVolunteerProgramAction('event_1', { enabled: false });

    expect(denied).toMatchObject({ ok: false, code: 'demo' });
    expect(mocks.saveVolunteerProgram).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();

    const roster = await listVolunteerRosterAction('event_1', { page: 1 });
    expect(roster.ok).toBe(true);
    expect(mocks.listVolunteerRoster).toHaveBeenCalledWith(
      'event_1',
      { page: 1 },
      { id: 'owner_clerk' },
    );
    expect(mocks.assertNotDemoEvent).toHaveBeenCalledTimes(1);
  });

  it('does not revalidate a rejected save', async () => {
    mocks.saveVolunteerProgram.mockResolvedValue({
      ok: false,
      code: 'invalid_request',
      message: 'Opening volunteer interest requires at least one enabled interest.',
    });

    const result = await saveVolunteerProgramAction('event_1', { signupOpen: true });

    expect(result.ok).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });

  it('serializes a missing deadline as null and does not query with a forged actor', async () => {
    mocks.getOrganizerVolunteerProgram.mockResolvedValue({
      ok: true,
      value: { ...storedProgram, deadline: null },
    });

    const result = await getOrganizerVolunteerProgramAction('event_1');

    expect(result).toMatchObject({ ok: true, value: { deadline: null } });
    expect(mocks.getOrganizerVolunteerProgram).toHaveBeenCalledWith('event_1', {
      id: 'owner_clerk',
    });
    expect(mocks.assertNotDemoEvent).not.toHaveBeenCalled();
  });

  const committedDraft = {
    id: 'waiver_ver_7',
    version: 7,
    text: 'I agree to the volunteer waiver as written.',
    textSha256: 'sha256-committed',
    createdById: 'owner_clerk',
    createdAt: '2027-06-02T12:00:00.000Z',
    approvedAt: null,
    approvedById: null,
  };

  function errorLogs(): Array<{ message?: string; scope?: string; context?: { eventId?: string } }> {
    return vi
      .mocked(console.error)
      .mock.calls.map((call) => {
        try {
          return JSON.parse(String(call[0])) as {
            message?: string;
            scope?: string;
            context?: { eventId?: string };
          };
        } catch {
          return null;
        }
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }

  it('returns the committed waiver draft when the event slug lookup fails', async () => {
    mocks.createVolunteerWaiverDraft.mockResolvedValue({
      ok: true,
      value: committedDraft,
    });
    mocks.eventFindUnique.mockRejectedValue(new Error('slug lookup failed'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const result = await createVolunteerWaiverDraftAction('event_1', {
        text: committedDraft.text,
      });

      expect(result).toEqual({ ok: true, value: committedDraft });
      if (result.ok) expect(result.value).toBe(committedDraft);
      expect(mocks.createVolunteerWaiverDraft).toHaveBeenCalledTimes(1);
      expect(mocks.createVolunteerWaiverDraft).toHaveBeenCalledWith(
        'event_1',
        { text: committedDraft.text },
        { id: 'owner_clerk' },
      );
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
      expect(errorLogs()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'volunteer program cache invalidation failed',
            scope: 'volunteer-program-actions',
            context: { eventId: 'event_1' },
          }),
        ]),
      );
      expect(errorLogs().some((entry) => entry.message === 'volunteer program write failed')).toBe(
        false,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('returns the committed waiver draft when revalidatePath throws', async () => {
    mocks.createVolunteerWaiverDraft.mockResolvedValue({
      ok: true,
      value: committedDraft,
    });
    mocks.revalidatePath.mockImplementation(() => {
      throw new Error('revalidate failed');
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const result = await createVolunteerWaiverDraftAction('event_1', {
        text: committedDraft.text,
      });

      expect(result).toEqual({ ok: true, value: committedDraft });
      if (result.ok) expect(result.value).toBe(committedDraft);
      expect(mocks.createVolunteerWaiverDraft).toHaveBeenCalledTimes(1);
      expect(mocks.eventFindUnique).toHaveBeenCalledTimes(1);
      expect(errorLogs()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'volunteer program cache invalidation failed',
            scope: 'volunteer-program-actions',
            context: { eventId: 'event_1' },
          }),
        ]),
      );
      expect(errorLogs().some((entry) => entry.message === 'volunteer program write failed')).toBe(
        false,
      );
    } finally {
      spy.mockRestore();
      mocks.revalidatePath.mockReset();
    }
  });

  it('still reports a thrown waiver draft mutation as unavailable', async () => {
    mocks.createVolunteerWaiverDraft.mockRejectedValue(new Error('connection reset'));

    const result = await createVolunteerWaiverDraftAction('event_1', {
      text: committedDraft.text,
    });

    expect(result).toEqual({
      ok: false,
      code: 'unavailable',
      message: 'Volunteer interest could not be updated. Please try again.',
    });
    expect(mocks.createVolunteerWaiverDraft).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('returns a waiver draft business failure unchanged', async () => {
    const businessFailure = {
      ok: false as const,
      code: 'conflict',
      message: 'A waiver version was saved at the same time. Retry the draft.',
    };
    mocks.createVolunteerWaiverDraft.mockResolvedValue(businessFailure);

    const result = await createVolunteerWaiverDraftAction('event_1', {
      text: committedDraft.text,
    });

    expect(result).toEqual(businessFailure);
    expect(mocks.createVolunteerWaiverDraft).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

const PROGRAM_ACTIONS_PATH =
  'src/app/(admin)/organizer/events/[slug]/volunteers/program-actions.ts';

function exportedFunctionBodies(source: string): Array<{ name: string; body: string }> {
  const starts = [...source.matchAll(/^export (?:async )?function (\w+)/gm)].map(
    (match) => ({ name: match[1]!, index: match.index! }),
  );
  return starts.map((start, index) => ({
    name: start.name,
    body: source.slice(start.index, starts[index + 1]?.index ?? source.length),
  }));
}

function parameterList(body: string): string {
  const paren = body.indexOf('(');
  let depth = 0;
  for (let i = paren; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')') {
      depth -= 1;
      if (depth === 0) return body.slice(0, i + 1);
    }
  }
  throw new Error(`unbalanced parameters in ${body.slice(0, 80)}`);
}

function functionBody(body: string): string {
  const params = parameterList(body);
  const brace = body.indexOf('{', params.length);
  if (brace < 0) throw new Error(`no body in ${body.slice(0, 80)}`);
  return body.slice(brace);
}

function firstAwaitStatement(inner: string): string {
  const awaitAt = inner.search(/\bawait\b/);
  if (awaitAt < 0) return '';
  let depth = 0;
  for (let i = awaitAt; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '(' || ch === '{' || ch === '[') depth += 1;
    else if (ch === ')' || ch === '}' || ch === ']') depth -= 1;
    else if (ch === ';' && depth === 0) return inner.slice(awaitAt, i);
  }
  return inner.slice(awaitAt);
}

/** The nine exports that previously returned readProgram/writeProgram with no await. */
const GUARDED_VOLUNTEER_EXPORTS = [
  'createVolunteerWaiverDraftAction',
  'approveVolunteerWaiverVersionAction',
  'listVolunteerRosterAction',
  'getOrganizerVolunteerProfileAction',
  'updateOrganizerVolunteerProfileAction',
  'setVolunteerProfileStatusAction',
  'grantVolunteerBenefitAction',
  'setVolunteerBenefitStatusAction',
  'exportVolunteerRosterAction',
] as const;

describe('volunteer export guard position (#363)', () => {
  const source = readFileSync(join(process.cwd(), PROGRAM_ACTIONS_PATH), 'utf8');

  it('each of the nine exports awaits requireEventMemberAction before anything else', () => {
    const fns = exportedFunctionBodies(source);
    for (const name of GUARDED_VOLUNTEER_EXPORTS) {
      const fn = fns.find((item) => item.name === name);
      if (!fn) throw new Error(`missing export ${name}`);
      expect(firstAwaitStatement(functionBody(fn.body)).trim(), name).toBe(
        "await requireEventMemberAction(eventId, 'event:manage')",
      );
    }
  });

  it('actorFor still guards, because three other exports call it', () => {
    const start = source.indexOf('async function actorFor');
    const end = source.indexOf('async function assertWritable');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(firstAwaitStatement(body).trim()).toBe(
      "await requireEventMemberAction(eventId, 'event:manage')",
    );
  });
});

describe('volunteer export guard ordering (#363)', () => {
  const ok = { ok: true as const, value: { id: 'row_1' } };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireEventMemberAction.mockResolvedValue(owner);
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.eventFindUnique.mockResolvedValue({ slug: 'summit' });
    mocks.createVolunteerWaiverDraft.mockResolvedValue(ok);
    mocks.approveVolunteerWaiverVersion.mockResolvedValue(ok);
    mocks.listVolunteerRoster.mockResolvedValue(ok);
    mocks.getOrganizerVolunteerProfile.mockResolvedValue(ok);
    mocks.updateOrganizerVolunteerProfile.mockResolvedValue(ok);
    mocks.setVolunteerProfileStatus.mockResolvedValue(ok);
    mocks.grantVolunteerBenefit.mockResolvedValue(ok);
    mocks.setVolunteerBenefitStatus.mockResolvedValue(ok);
    mocks.exportVolunteerRoster.mockResolvedValue(ok);
    mocks.getOrganizerVolunteerProgram.mockResolvedValue(ok);
    mocks.saveVolunteerProgram.mockResolvedValue(ok);
    mocks.selectCurrentVolunteerWaiverVersion.mockResolvedValue(ok);
  });

  const cases: Array<{
    name: string;
    call: () => Promise<unknown>;
    service: { mock: { invocationCallOrder: number[] } };
  }> = [
    {
      name: 'createVolunteerWaiverDraftAction',
      call: () => createVolunteerWaiverDraftAction('event_1', { text: 'I agree' }),
      service: mocks.createVolunteerWaiverDraft,
    },
    {
      name: 'approveVolunteerWaiverVersionAction',
      call: () => approveVolunteerWaiverVersionAction('event_1', 'ver_1'),
      service: mocks.approveVolunteerWaiverVersion,
    },
    {
      name: 'listVolunteerRosterAction',
      call: () => listVolunteerRosterAction('event_1', { page: 1 }),
      service: mocks.listVolunteerRoster,
    },
    {
      name: 'getOrganizerVolunteerProfileAction',
      call: () => getOrganizerVolunteerProfileAction('event_1', 'profile_1'),
      service: mocks.getOrganizerVolunteerProfile,
    },
    {
      name: 'updateOrganizerVolunteerProfileAction',
      call: () =>
        updateOrganizerVolunteerProfileAction('event_1', 'profile_1', { name: 'Ada' }),
      service: mocks.updateOrganizerVolunteerProfile,
    },
    {
      name: 'setVolunteerProfileStatusAction',
      call: () => setVolunteerProfileStatusAction('event_1', 'profile_1', 'ACTIVE'),
      service: mocks.setVolunteerProfileStatus,
    },
    {
      name: 'grantVolunteerBenefitAction',
      call: () => grantVolunteerBenefitAction('event_1', 'profile_1', 'pass'),
      service: mocks.grantVolunteerBenefit,
    },
    {
      name: 'setVolunteerBenefitStatusAction',
      call: () =>
        setVolunteerBenefitStatusAction('event_1', 'profile_1', 'pass', 'ISSUED'),
      service: mocks.setVolunteerBenefitStatus,
    },
    {
      name: 'exportVolunteerRosterAction',
      call: () => exportVolunteerRosterAction('event_1', { search: 'ada' }),
      service: mocks.exportVolunteerRoster,
    },
  ];

  it.each(cases)(
    '$name resolves both guards before the service and refuses a non-manager before it',
    async ({ call, service }) => {
      await call();

      expect(mocks.requireEventMemberAction).toHaveBeenCalledTimes(2);
      expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
        'event_1',
        'event:manage',
      );
      expect(mocks.requireEventMemberAction.mock.invocationCallOrder[0]).toBeLessThan(
        service.mock.invocationCallOrder[0]!,
      );
      expect(mocks.requireEventMemberAction.mock.invocationCallOrder[1]).toBeLessThan(
        service.mock.invocationCallOrder[0]!,
      );

      vi.clearAllMocks();
      mocks.requireEventMemberAction.mockResolvedValue(null);
      await call();
      expect(service).not.toHaveBeenCalled();
      expect(mocks.eventFindUnique).not.toHaveBeenCalled();
      expect(mocks.assertNotDemoEvent).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'getOrganizerVolunteerProgramAction',
      () => getOrganizerVolunteerProgramAction('event_1'),
      () => mocks.getOrganizerVolunteerProgram,
    ],
    [
      'saveVolunteerProgramAction',
      () => saveVolunteerProgramAction('event_1', { enabled: false }),
      () => mocks.saveVolunteerProgram,
    ],
    [
      'selectCurrentVolunteerWaiverVersionAction',
      () => selectCurrentVolunteerWaiverVersionAction('event_1', 'ver_1'),
      () => mocks.selectCurrentVolunteerWaiverVersion,
    ],
  ] as const)(
    '%s still refuses before its service when actorFor is the only guard',
    async (_name, call, service) => {
      mocks.requireEventMemberAction.mockResolvedValue(null);
      const result = await call();
      expect(result).toMatchObject({ ok: false, code: 'forbidden' });
      expect(service()).not.toHaveBeenCalled();
      expect(mocks.eventFindUnique).not.toHaveBeenCalled();
      expect(mocks.assertNotDemoEvent).not.toHaveBeenCalled();
      expect(mocks.requireEventMemberAction).toHaveBeenCalledTimes(1);
      expect(mocks.requireEventMemberAction).toHaveBeenCalledWith(
        'event_1',
        'event:manage',
      );
    },
  );
});
