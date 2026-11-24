/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * INVENTORY — src/app/(admin)/organizer/events/[slug]/attendance/actions.ts
 * (no $transaction on any export)
 *
 * Gate: requireEventPermission('event:manage', { eventSlug: input.eventSlug }),
 * which returns requireAdmin(). The export route uses { eventSlug: slug }
 * after awaiting the route param and before any database read.
 * recordSessionScanAction — requireAdmin deny (no recordEvidence, no runDetectors); event missing→not_found; demo throw only for assertNotDemoEvent(event.id); write recordSessionAttendanceEvidence; best-effort write runExceptionDetectorsForEvent(event.id); SessionAttendanceError→{ok:false,error,code}; happy {ok:true,id,message}; idempotent_replay message
 * correctEvidenceAction — requireAdmin deny (no correctEvidence, no runDetectors); event missing→not_found; demo throw only for assertNotDemoEvent(event.id); write correctSessionAttendanceEvidence; best-effort write runExceptionDetectorsForEvent(event.id); SessionAttendanceError; happy correction message
 * resolveExceptionAction — requireAdmin deny; event missing→not_found; demo throw only for assertNotDemoEvent(event.id); write resolveAttendanceException; AttendanceExceptionError; happy Exception resolved
 * syncVirtualEvidenceAction — requireAdmin deny (no syncVirtual, no runDetectors); event missing→not_found; demo throw only for assertNotDemoEvent(event.id); write syncVirtualEvidenceForEvent(event.id) + runExceptionDetectorsForEvent(event.id); happy stats
 * runDetectorsAction — requireAdmin deny; event missing→not_found; demo throw only for assertNotDemoEvent(event.id); write runExceptionDetectorsForEvent(event.id); happy stats
 * loadSessionRosterAction — requireAdmin deny→Could not load roster; event missing; roster null→Session not found; read-only buildSessionRoster({eventId:event.id, sessionId}); happy roster
 * searchRegistrationsAction — requireAdmin deny→Search failed; event missing; blank query→[] without findMany; read prisma.registration.findMany (eventId-scoped); happy ISO checkInAt
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => {
  class SessionAttendanceError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = 'SessionAttendanceError';
    }
  }
  class AttendanceExceptionError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = 'AttendanceExceptionError';
    }
  }
  return {
    SessionAttendanceError,
    AttendanceExceptionError,
    requireAdmin: vi.fn(),
    requireEventPermission: vi.fn(),
    sessionRosterToCsv: vi.fn(),
    eventFindUnique: vi.fn(),
    registrationFindMany: vi.fn(),
    assertNotDemoEvent: vi.fn(),
    recordEvidence: vi.fn(),
    correctEvidence: vi.fn(),
    syncVirtual: vi.fn(),
    resolveException: vi.fn(),
    runDetectors: vi.fn(),
    buildRoster: vi.fn(),
    revalidatePath: vi.fn(),
  };
});

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { findMany: mocks.registrationFindMany },
  },
}));
vi.mock('@/lib/demo-mode-guard', () => ({
  assertNotDemoEvent: mocks.assertNotDemoEvent,
}));
vi.mock('@/lib/session-attendance-evidence', () => ({
  SessionAttendanceError: mocks.SessionAttendanceError,
  recordSessionAttendanceEvidence: mocks.recordEvidence,
  correctSessionAttendanceEvidence: mocks.correctEvidence,
  syncVirtualEvidenceForEvent: mocks.syncVirtual,
}));
vi.mock('@/lib/session-attendance-exceptions', () => ({
  AttendanceExceptionError: mocks.AttendanceExceptionError,
  resolveAttendanceException: mocks.resolveException,
  runExceptionDetectorsForEvent: mocks.runDetectors,
}));
vi.mock('@/lib/session-attendance-roster', () => ({
  buildSessionRoster: mocks.buildRoster,
  sessionRosterToCsv: mocks.sessionRosterToCsv,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import {
  correctEvidenceAction,
  loadSessionRosterAction,
  recordSessionScanAction,
  resolveExceptionAction,
  runDetectorsAction,
  searchRegistrationsAction,
  syncVirtualEvidenceAction,
} from '@/app/(admin)/organizer/events/[slug]/attendance/actions';
import { GET as exportAttendanceRoster } from '@/app/(admin)/organizer/events/[slug]/attendance/export/route';

const EVENT = { id: 'evt-1', slug: 'example-conf-2027', name: 'Example Conf' };

/** Only a slug lookup for EVENT.slug hits; `where: { id: slug }` misses. */
function eventForWhere(args: { where?: { slug?: string; id?: string } } = {}) {
  return args.where?.slug === EVENT.slug ? EVENT : null;
}

function scan(
  overrides: Partial<Parameters<typeof recordSessionScanAction>[0]> = {}
) {
  return {
    eventSlug: EVENT.slug,
    sessionId: 'sess-1',
    registrationId: 'reg-1',
    kind: 'ENTRY_SCAN' as const,
    ...overrides,
  };
}

function correct(
  overrides: Partial<Parameters<typeof correctEvidenceAction>[0]> = {}
) {
  return {
    eventSlug: EVENT.slug,
    supersedeId: 'ev-old',
    kind: 'MANUAL' as const,
    occurredAt: '2026-09-01T12:00:00.000Z',
    reason: 'mistyped scan',
    ...overrides,
  };
}

const EXCEPTION_IN = {
  eventSlug: EVENT.slug,
  exceptionId: 'ex-1',
  status: 'RESOLVED' as const,
  resolutionNote: 'ok',
};
const ROSTER_IN = { eventSlug: EVENT.slug, sessionId: 'sess-1' };
const SEARCH_IN = { eventSlug: EVENT.slug, query: 'ada' };

/** Rejects only the resolved event id. A slug or foreign id must not block the write. */
async function rejectResolvedDemoEvent(eventId: unknown): Promise<void> {
  if (eventId === EVENT.id) throw new Error('demo');
}

async function virtualSyncFor(eventId: unknown) {
  if (eventId !== EVENT.id) return { created: -1, replayed: -1, skipped: -1 };
  return { created: 2, replayed: 1, skipped: 3 };
}

async function detectorsFor(eventId: unknown) {
  if (eventId !== EVENT.id) return { findings: -1, created: -1, updated: -1 };
  return { findings: 4, created: 1, updated: 3 };
}

async function rosterFor(
  args: { eventId?: unknown; sessionId?: unknown } | undefined,
  rows: ReadonlyArray<{ id: string }>
) {
  if (args?.eventId !== EVENT.id || args.sessionId !== ROSTER_IN.sessionId) return null;
  return { sessionId: ROSTER_IN.sessionId, rows };
}

const scanAct = () => recordSessionScanAction(scan());
const correctAct = () => correctEvidenceAction(correct());
const resolveAct = () => resolveExceptionAction(EXCEPTION_IN);
const syncAct = () => syncVirtualEvidenceAction({ eventSlug: EVENT.slug });
const detectAct = () => runDetectorsAction({ eventSlug: EVENT.slug });
const rosterAct = () => loadSessionRosterAction(ROSTER_IN);
const searchAct = () => searchRegistrationsAction(SEARCH_IN);

describe('organizer attendance actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockImplementation(eventForWhere);
    mocks.assertNotDemoEvent.mockResolvedValue(undefined);
    mocks.recordEvidence.mockResolvedValue({
      evidence: { id: 'ev-1' },
      status: 'created',
    });
    mocks.correctEvidence.mockResolvedValue({ id: 'ev-2' });
    mocks.resolveException.mockResolvedValue({ id: 'ex-1' });
    mocks.syncVirtual.mockImplementation(virtualSyncFor);
    mocks.runDetectors.mockImplementation(detectorsFor);
    mocks.buildRoster.mockImplementation(
      (args: { eventId?: unknown; sessionId?: unknown } | undefined) => rosterFor(args, [])
    );
    mocks.registrationFindMany.mockResolvedValue([]);
  });

  it.each([
    ['recordSessionScanAction requireAdmin deny writes nothing', scanAct, () => mocks.recordEvidence, { ok: false, error: 'Could not record evidence', code: 'unexpected' }],
    ['correctEvidenceAction requireAdmin deny writes nothing', correctAct, () => mocks.correctEvidence, { ok: false, error: 'Could not correct evidence', code: 'unexpected' }],
    ['resolveExceptionAction requireAdmin deny writes nothing', resolveAct, () => mocks.resolveException, { ok: false, error: 'Could not resolve exception', code: 'unexpected' }],
    ['syncVirtualEvidenceAction requireAdmin deny writes nothing', syncAct, () => mocks.syncVirtual, { ok: false, error: 'Could not sync virtual evidence', code: 'unexpected' }],
    ['runDetectorsAction requireAdmin deny writes nothing', detectAct, () => mocks.runDetectors, { ok: false, error: 'Could not run detectors', code: 'unexpected' }],
    ['loadSessionRosterAction requireAdmin deny writes nothing', rosterAct, () => mocks.buildRoster, { ok: false, error: 'Could not load roster' }],
    ['searchRegistrationsAction requireAdmin deny writes nothing', searchAct, () => mocks.registrationFindMany, { ok: false, error: 'Search failed' }],
  ] as const)('%s', async (_title, run, write, expected) => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const result = await run();
    expect(result).toEqual(expected);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: EVENT.slug,
    });
    expect(write()).not.toHaveBeenCalled();
    expect(mocks.runDetectors).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });

  it.each([
    ['recordSessionScanAction', scanAct],
    ['correctEvidenceAction', correctAct],
    ['resolveExceptionAction', resolveAct],
    ['syncVirtualEvidenceAction', syncAct],
    ['runDetectorsAction', detectAct],
    ['loadSessionRosterAction', rosterAct],
    ['searchRegistrationsAction', searchAct],
  ] as const)('%s calls requireEventPermission with the event slug', async (_name, run) => {
    await run();
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: EVENT.slug,
    });
  });

  it.each([
    ['recordSessionScanAction returns not_found when event is missing', scanAct, () => mocks.recordEvidence, { ok: false, error: 'Event not found', code: 'not_found' }],
    ['correctEvidenceAction returns not_found when event is missing', correctAct, () => mocks.correctEvidence, { ok: false, error: 'Event not found', code: 'not_found' }],
    ['resolveExceptionAction returns not_found when event is missing', resolveAct, () => mocks.resolveException, { ok: false, error: 'Event not found', code: 'not_found' }],
    ['syncVirtualEvidenceAction returns not_found when event is missing', syncAct, () => mocks.syncVirtual, { ok: false, error: 'Event not found', code: 'not_found' }],
    ['runDetectorsAction returns not_found when event is missing', detectAct, () => mocks.runDetectors, { ok: false, error: 'Event not found', code: 'not_found' }],
    ['loadSessionRosterAction returns Event not found when event is missing', rosterAct, () => mocks.buildRoster, { ok: false, error: 'Event not found' }],
    ['searchRegistrationsAction returns Event not found when event is missing', searchAct, () => mocks.registrationFindMany, { ok: false, error: 'Event not found' }],
  ] as const)('%s', async (_title, run, write, expected) => {
    mocks.eventFindUnique.mockResolvedValueOnce(null);
    const result = await run();
    expect(result).toEqual(expected);
    expect(write()).not.toHaveBeenCalled();
    expect(mocks.runDetectors).not.toHaveBeenCalled();
  });

  it.each([
    ['recordSessionScanAction demo guard blocks evidence write', scanAct, () => mocks.recordEvidence],
    ['correctEvidenceAction demo guard blocks correction write', correctAct, () => mocks.correctEvidence],
    ['resolveExceptionAction demo guard blocks exception write', resolveAct, () => mocks.resolveException],
    ['syncVirtualEvidenceAction demo guard blocks virtual sync', syncAct, () => mocks.syncVirtual],
    ['runDetectorsAction demo guard blocks detector run', detectAct, () => mocks.runDetectors],
  ] as const)('%s', async (_title, run, write) => {
    mocks.assertNotDemoEvent.mockImplementation(rejectResolvedDemoEvent);
    const result = await run();
    expect(result).toMatchObject({ ok: false });
    expect(write()).not.toHaveBeenCalled();
    expect(mocks.runDetectors).not.toHaveBeenCalled();
    expect(mocks.assertNotDemoEvent).toHaveBeenCalledWith(EVENT.id);
  });

  it('recordSessionScanAction returns recorded evidence id', async () => {
    const result = await recordSessionScanAction(scan({ deviceId: 'gun-1' }));
    expect(result).toEqual({
      ok: true,
      id: 'ev-1',
      message: 'Evidence recorded',
    });
    expect(mocks.eventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { slug: EVENT.slug } })
    );
    expect(mocks.recordEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: EVENT.id,
        sessionId: 'sess-1',
        registrationId: 'reg-1',
        kind: 'ENTRY_SCAN',
        source: 'scanner',
        recordedByClerkId: 'admin-1',
        deviceId: 'gun-1',
      })
    );
  });

  it('recordSessionScanAction runs detectors after evidence write', async () => {
    await recordSessionScanAction(scan());
    expect(mocks.recordEvidence).toHaveBeenCalled();
    expect(mocks.runDetectors).toHaveBeenCalledWith(EVENT.id);
    expect(mocks.recordEvidence.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runDetectors.mock.invocationCallOrder[0]
    );
  });

  it('recordSessionScanAction reports idempotent replay message', async () => {
    mocks.recordEvidence.mockResolvedValueOnce({
      evidence: { id: 'ev-1' },
      status: 'idempotent_replay',
    });
    const result = await recordSessionScanAction(scan());
    expect(result).toEqual({
      ok: true,
      id: 'ev-1',
      message: 'Scan already recorded (offline replay)',
    });
  });

  it('recordSessionScanAction maps SessionAttendanceError to ActionResult', async () => {
    mocks.recordEvidence.mockRejectedValueOnce(
      new mocks.SessionAttendanceError('dup', 'conflict')
    );
    const result = await recordSessionScanAction(scan());
    expect(result).toEqual({ ok: false, error: 'dup', code: 'conflict' });
    expect(mocks.runDetectors).not.toHaveBeenCalled();
  });

  it('correctEvidenceAction returns superseded correction id', async () => {
    const result = await correctEvidenceAction(correct());
    expect(result).toEqual({
      ok: true,
      id: 'ev-2',
      message: 'Correction recorded (prior evidence superseded)',
    });
    expect(mocks.correctEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: EVENT.id,
        supersedeId: 'ev-old',
        source: 'manual',
        recordedByClerkId: 'admin-1',
      })
    );
  });

  it('correctEvidenceAction runs detectors after correction write', async () => {
    await correctEvidenceAction(correct());
    expect(mocks.correctEvidence).toHaveBeenCalled();
    expect(mocks.runDetectors).toHaveBeenCalledWith(EVENT.id);
    expect(mocks.correctEvidence.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runDetectors.mock.invocationCallOrder[0]
    );
  });

  it('correctEvidenceAction maps SessionAttendanceError to ActionResult', async () => {
    mocks.correctEvidence.mockRejectedValueOnce(
      new mocks.SessionAttendanceError('gone', 'not_found')
    );
    expect(await correctEvidenceAction(correct())).toEqual({
      ok: false,
      error: 'gone',
      code: 'not_found',
    });
    expect(mocks.runDetectors).not.toHaveBeenCalled();
  });

  it('resolveExceptionAction returns resolved exception id', async () => {
    const result = await resolveExceptionAction({
      eventSlug: EVENT.slug,
      exceptionId: 'ex-1',
      status: 'RESOLVED',
      resolutionNote: 'checked in late',
    });
    expect(result).toEqual({
      ok: true,
      id: 'ex-1',
      message: 'Exception resolved',
    });
    expect(mocks.resolveException).toHaveBeenCalledWith({
      eventId: EVENT.id,
      exceptionId: 'ex-1',
      status: 'RESOLVED',
      resolutionNote: 'checked in late',
      resolvedByClerkId: 'admin-1',
    });
  });

  it('resolveExceptionAction maps AttendanceExceptionError to ActionResult', async () => {
    mocks.resolveException.mockRejectedValueOnce(
      new mocks.AttendanceExceptionError('closed', 'conflict')
    );
    expect(
      await resolveExceptionAction({
        eventSlug: EVENT.slug,
        exceptionId: 'ex-1',
        status: 'DISMISSED',
        resolutionNote: 'n',
      })
    ).toEqual({ ok: false, error: 'closed', code: 'conflict' });
  });

  it('syncVirtualEvidenceAction returns created replayed skipped stats', async () => {
    const result = await syncVirtualEvidenceAction({ eventSlug: EVENT.slug });
    expect(result).toEqual({
      ok: true,
      message: 'Virtual sync: 2 created, 1 replayed, 3 skipped',
      stats: {
        created: 2,
        replayed: 1,
        skipped: 3,
        findings: 4,
        exceptionsCreated: 1,
      },
    });
    expect(mocks.syncVirtual).toHaveBeenCalledWith(EVENT.id);
    expect(mocks.runDetectors).toHaveBeenCalledWith(EVENT.id);
    expect(mocks.syncVirtual.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.runDetectors.mock.invocationCallOrder[0]
    );
  });

  it('runDetectorsAction returns findings stats', async () => {
    const result = await runDetectorsAction({ eventSlug: EVENT.slug });
    expect(result).toEqual({
      ok: true,
      message: 'Detectors: 4 findings (1 new, 3 refreshed)',
      stats: { findings: 4, created: 1, updated: 3 },
    });
    expect(mocks.runDetectors).toHaveBeenCalledWith(EVENT.id);
  });

  it('loadSessionRosterAction returns roster from builder', async () => {
    const roster = { sessionId: 'sess-1', rows: [{ id: 'reg-1' }] };
    mocks.buildRoster.mockImplementation(
      (args: { eventId?: unknown; sessionId?: unknown } | undefined) =>
        rosterFor(args, roster.rows)
    );
    expect(await loadSessionRosterAction(ROSTER_IN)).toEqual({
      ok: true,
      roster,
    });
    expect(mocks.buildRoster).toHaveBeenCalledWith({
      eventId: EVENT.id,
      sessionId: ROSTER_IN.sessionId,
    });
  });

  it('loadSessionRosterAction returns Session not found when builder is null', async () => {
    mocks.buildRoster.mockResolvedValueOnce(null);
    expect(
      await loadSessionRosterAction({
        eventSlug: EVENT.slug,
        sessionId: 'missing',
      })
    ).toEqual({ ok: false, error: 'Session not found' });
    expect(mocks.buildRoster).toHaveBeenCalledWith({
      eventId: EVENT.id,
      sessionId: 'missing',
    });
  });

  it('searchRegistrationsAction returns empty results for blank query without findMany', async () => {
    const result = await searchRegistrationsAction({
      eventSlug: EVENT.slug,
      query: '  ',
    });
    expect(result).toEqual({ ok: true, results: [] });
    expect(mocks.registrationFindMany).not.toHaveBeenCalled();
  });

  it('searchRegistrationsAction maps registration rows including checkInAt ISO', async () => {
    const at = new Date('2026-09-01T15:00:00.000Z');
    mocks.registrationFindMany.mockResolvedValueOnce([
      {
        id: 'reg-1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        checkInAt: at,
      },
    ]);
    expect(await searchRegistrationsAction(SEARCH_IN)).toEqual({
      ok: true,
      results: [
        {
          id: 'reg-1',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
          checkInAt: '2026-09-01T15:00:00.000Z',
        },
      ],
    });
    expect(mocks.registrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ eventId: EVENT.id }),
      })
    );
  });

  it('roster export denies before reading the event or roster', async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error('Unauthorized'));
    const request = new NextRequest(
      'http://localhost/organizer/events/example-conf-2027/attendance/export?sessionId=sess-1',
    );
    await expect(
      exportAttendanceRoster(request, { params: Promise.resolve({ slug: EVENT.slug }) }),
    ).rejects.toThrow('Unauthorized');
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: EVENT.slug,
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.buildRoster).not.toHaveBeenCalled();
    expect(mocks.sessionRosterToCsv).not.toHaveBeenCalled();
  });

  it('roster export calls requireEventPermission with the slug before the csv write', async () => {
    mocks.buildRoster.mockResolvedValueOnce({
      sessionId: 'sess-1',
      session: { title: 'Keynote' },
      rows: [],
    });
    mocks.sessionRosterToCsv.mockReturnValue('csv-body');
    const request = new NextRequest(
      'http://localhost/organizer/events/example-conf-2027/attendance/export?sessionId=sess-1',
    );
    const response = await exportAttendanceRoster(request, {
      params: Promise.resolve({ slug: EVENT.slug }),
    });
    expect(response.status).toBe(200);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: EVENT.slug,
    });
    expect(await response.text()).toBe('csv-body');
    expect(mocks.sessionRosterToCsv).toHaveBeenCalled();
  });
});
