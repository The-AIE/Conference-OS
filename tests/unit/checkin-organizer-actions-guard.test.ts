/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#363 — organizer check-in wrappers must await
 * requireCheckinOrAdmin before the shared staff implementation touches
 * registration rows. The implementation keeps its own guard: the kiosk
 * (checkin-app.tsx) imports those functions directly.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEventCheckinAccess: vi.fn(),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  count: vi.fn(),
  reconcileCheckInScan: vi.fn(),
}));

vi.mock('@/lib/checkin-access', () => ({
  requireEventCheckinAccess: mocks.requireEventCheckinAccess,
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    registration: {
      findMany: mocks.findMany,
      findFirst: mocks.findFirst,
      updateMany: mocks.updateMany,
      count: mocks.count,
    },
  },
}));

vi.mock('@/lib/checkin-reconciliation', () => ({
  reconcileCheckInScan: mocks.reconcileCheckInScan,
}));

import {
  checkInAttendee,
  getCheckInStats,
  lookupByQrCode,
  searchAttendees,
  undoCheckIn,
} from '../../src/app/(admin)/organizer/events/[slug]/checkin/actions';
import {
  checkInAttendee as checkInAttendeeStaff,
  getCheckInStats as getCheckInStatsStaff,
  lookupByQrCode as lookupByQrCodeStaff,
  searchAttendees as searchAttendeesStaff,
  undoCheckIn as undoCheckInStaff,
} from '@/lib/checkin-staff-actions';

const REGISTRATION = {
  id: 'reg_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  avatarUrl: null,
  status: 'CHECKED_IN',
  checkInAt: new Date('2026-11-24T00:00:00.000Z'),
  qrCode: 'qr-1',
  ticketType: { name: 'General' },
};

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

/** The first await statement only. A later guard does not count. */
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

const WRAPPER_NAMES = [
  'searchAttendees',
  'checkInAttendee',
  'undoCheckIn',
  'getCheckInStats',
  'lookupByQrCode',
] as const;

describe('organizer check-in wrapper source (#363)', () => {
  const source = readFileSync(
    join(
      process.cwd(),
      'src/app/(admin)/organizer/events/[slug]/checkin/actions.ts',
    ),
    'utf8',
  );
  const staff = readFileSync(
    join(process.cwd(), 'src/lib/checkin-staff-actions.ts'),
    'utf8',
  );

  it('each wrapper first await is requireEventCheckinAccess(eventId)', () => {
    const fns = exportedFunctionBodies(source);
    expect(fns.map((fn) => fn.name)).toEqual([...WRAPPER_NAMES]);
    for (const fn of fns) {
      const statement = firstAwaitStatement(functionBody(fn.body)).trim();
      expect(statement, fn.name).toBe('await requireEventCheckinAccess(eventId)');
    }
  });

  it('each staff implementation still guards before any later await', () => {
    const fns = exportedFunctionBodies(staff).filter((fn) =>
      (WRAPPER_NAMES as readonly string[]).includes(fn.name),
    );
    expect(fns.map((fn) => fn.name)).toEqual([...WRAPPER_NAMES]);
    for (const fn of fns) {
      const statement = firstAwaitStatement(functionBody(fn.body)).trim();
      expect(statement, fn.name).toBe('await requireEventCheckinAccess(eventId)');
    }
  });
});

describe('organizer check-in wrapper runtime (#363)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireEventCheckinAccess.mockResolvedValue({
      audience: 'organizer',
      userId: 'user_checkin',
    });
    mocks.findMany.mockResolvedValue([REGISTRATION]);
    mocks.findFirst.mockResolvedValue(REGISTRATION);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.count.mockResolvedValue(1);
    mocks.reconcileCheckInScan.mockResolvedValue({
      status: 'checked_in',
      message: 'checked in',
    });
  });

  it.each([
    ['searchAttendees', () => searchAttendees('event_1', 'ada'), mocks.findMany],
    ['lookupByQrCode', () => lookupByQrCode('event_1', 'qr-1'), mocks.findFirst],
    [
      'checkInAttendee',
      () => checkInAttendee('event_1', 'reg_1'),
      mocks.reconcileCheckInScan,
    ],
  ] as const)(
    '%s calls the guard twice, both before the first data call',
    async (_name, call, data) => {
      await call();

      expect(mocks.requireEventCheckinAccess).toHaveBeenCalledTimes(2);
      expect(mocks.requireEventCheckinAccess).toHaveBeenCalledWith('event_1');
      expect(mocks.requireEventCheckinAccess.mock.invocationCallOrder[0]).toBeLessThan(
        data.mock.invocationCallOrder[0]!,
      );
      expect(mocks.requireEventCheckinAccess.mock.invocationCallOrder[1]).toBeLessThan(
        data.mock.invocationCallOrder[0]!,
      );
    },
  );

  it('getCheckInStats guards before either registration count', async () => {
    await getCheckInStats('event_1');

    expect(mocks.requireEventCheckinAccess).toHaveBeenCalledTimes(2);
    expect(mocks.requireEventCheckinAccess).toHaveBeenCalledWith('event_1');
    expect(mocks.count).toHaveBeenCalledTimes(2);
    for (const order of mocks.count.mock.invocationCallOrder) {
      expect(mocks.requireEventCheckinAccess.mock.invocationCallOrder[1]).toBeLessThan(
        order,
      );
    }
  });

  it('undoCheckIn guards before the registration read and the status write', async () => {
    await undoCheckIn('event_1', 'reg_1');

    expect(mocks.requireEventCheckinAccess).toHaveBeenCalledTimes(2);
    expect(mocks.requireEventCheckinAccess).toHaveBeenCalledWith('event_1');
    expect(mocks.requireEventCheckinAccess.mock.invocationCallOrder[1]).toBeLessThan(
      mocks.findFirst.mock.invocationCallOrder[0]!,
    );
    expect(mocks.findFirst.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.updateMany.mock.invocationCallOrder[0]!,
    );
  });

  it.each([
    ['searchAttendees', () => searchAttendees('event_1', 'ada')],
    ['checkInAttendee', () => checkInAttendee('event_1', 'reg_1')],
    ['undoCheckIn', () => undoCheckIn('event_1', 'reg_1')],
    ['getCheckInStats', () => getCheckInStats('event_1')],
    ['lookupByQrCode', () => lookupByQrCode('event_1', 'qr-1')],
  ] as const)('%s refuses a non-checkin caller before any data call', async (_name, call) => {
    mocks.requireEventCheckinAccess.mockRejectedValue(new Error('unauthorized'));

    await expect(call()).rejects.toThrow(/unauthorized/);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.reconcileCheckInScan).not.toHaveBeenCalled();
  });
});

describe('check-in staff actions used by checkin-app.tsx (#363)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireEventCheckinAccess.mockResolvedValue({
      audience: 'organizer',
      userId: 'user_checkin',
    });
    mocks.findMany.mockResolvedValue([REGISTRATION]);
    mocks.findFirst.mockResolvedValue(REGISTRATION);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.count.mockResolvedValue(2);
    mocks.reconcileCheckInScan.mockResolvedValue({
      status: 'checked_in',
      message: 'checked in',
    });
  });

  it.each([
    ['searchAttendees', () => searchAttendeesStaff('event_1', 'ada'), () => mocks.findMany],
    ['lookupByQrCode', () => lookupByQrCodeStaff('event_1', 'qr-1'), () => mocks.findFirst],
    [
      'checkInAttendee',
      () => checkInAttendeeStaff('event_1', 'reg_1'),
      () => mocks.reconcileCheckInScan,
    ],
  ] as const)(
    '%s resolves requireEventCheckinAccess before its data call',
    async (_name, call, data) => {
      await call();
      const boundary = data();
      expect(mocks.requireEventCheckinAccess).toHaveBeenCalledTimes(1);
      expect(mocks.requireEventCheckinAccess).toHaveBeenCalledWith('event_1');
      expect(mocks.requireEventCheckinAccess.mock.invocationCallOrder[0]).toBeLessThan(
        boundary.mock.invocationCallOrder[0]!,
      );
    },
  );

  it('CHECKIN name search omits email and qrCode', async () => {
    mocks.requireEventCheckinAccess.mockResolvedValue({
      audience: 'checkin',
      userId: 'user_door',
    });

    const results = await searchAttendeesStaff('event_1', 'ada');

    expect(results).toEqual([
      expect.objectContaining({
        id: 'reg_1',
        firstName: 'Ada',
        email: null,
        qrCode: null,
      }),
    ]);
  });

  it('getCheckInStats and undoCheckIn refuse before registration queries', async () => {
    mocks.requireEventCheckinAccess.mockRejectedValue(new Error('unauthorized'));

    await expect(getCheckInStatsStaff('event_1')).rejects.toThrow(/unauthorized/);
    await expect(undoCheckInStaff('event_1', 'reg_1')).rejects.toThrow(/unauthorized/);
    expect(mocks.count).not.toHaveBeenCalled();
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
