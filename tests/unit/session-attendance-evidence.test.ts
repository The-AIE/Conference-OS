/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * SEAM-ONLY — src/lib/session-attendance-evidence.ts
 * This file tests recordSessionAttendanceEvidence only. It does not exercise
 * correctSessionAttendanceEvidence, syncVirtualEvidenceForEvent,
 * listActiveEvidence, isActiveEvidence, or virtualEvidenceClientEventId.
 * No auth gate. Single create write, no $transaction.
 * recordSessionAttendanceEvidence: unknown kind; bad confidence; empty source;
 * missing ids; occurredAt older than the offline window; clientEventId too long
 * (MAX_CLIENT_EVENT_ID_LENGTH); idempotent replay; registration/session not in
 * event; create; P2002→idempotent_replay
 */

import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  evidenceFindUnique: vi.fn(),
  evidenceCreate: vi.fn(),
  registrationFindFirst: vi.fn(),
  sessionFindFirst: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    sessionAttendanceEvidence: {
      findUnique: mocks.evidenceFindUnique,
      create: mocks.evidenceCreate,
    },
    registration: { findFirst: mocks.registrationFindFirst },
    session: { findFirst: mocks.sessionFindFirst },
  },
}));

import {
  MAX_CLIENT_EVENT_ID_LENGTH,
  recordSessionAttendanceEvidence,
} from '@/lib/session-attendance-evidence';

const NOW = new Date('2026-09-16T12:00:00.000Z');
const BASE = {
  eventId: 'event-1',
  sessionId: 'sess-1',
  registrationId: 'reg-1',
  kind: 'ENTRY_SCAN' as const,
  occurredAt: NOW,
  source: 'scanner',
};
const REGS = [
  { id: 'reg-1', eventId: 'event-1' },
  { id: 'reg-foreign', eventId: 'event-other' },
];
const SESSIONS = [
  { id: 'sess-1', eventId: 'event-1' },
  { id: 'sess-foreign', eventId: 'event-other' },
];

function matchWhere<T extends Record<string, string>>(rows: T[], where: Record<string, unknown>) {
  return rows.find((row) => Object.entries(where).every(([k, v]) => row[k] === v)) ?? null;
}

describe('recordSessionAttendanceEvidence', () => {
  const rows: Array<Record<string, unknown>> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    rows.length = 0;
    mocks.evidenceFindUnique.mockResolvedValue(null);
    mocks.registrationFindFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => matchWhere(REGS, where)
    );
    mocks.sessionFindFirst.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => matchWhere(SESSIONS, where)
    );
    mocks.evidenceCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const evidence = { id: 'ev-1', ...data };
      rows.push(evidence);
      return evidence;
    });
  });

  it('recordSessionAttendanceEvidence rejects an unknown evidence kind', async () => {
    await expect(
      recordSessionAttendanceEvidence({ ...BASE, kind: 'NOPE' as 'ENTRY_SCAN' }, NOW)
    ).rejects.toMatchObject({
      name: 'SessionAttendanceError',
      message: 'Unknown evidence kind: NOPE',
      code: 'invalid_input',
    });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence rejects an invalid confidence', async () => {
    await expect(
      recordSessionAttendanceEvidence({ ...BASE, confidence: 'BOGUS' as 'HIGH' }, NOW)
    ).rejects.toMatchObject({
      name: 'SessionAttendanceError',
      message: 'confidence must be HIGH, MEDIUM, or LOW',
      code: 'invalid_input',
    });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it('recordSessionAttendanceEvidence requires a source', async () => {
    await expect(recordSessionAttendanceEvidence({ ...BASE, source: '  ' }, NOW)).rejects.toMatchObject({
      message: 'source is required',
      code: 'invalid_input',
    });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence requires eventId sessionId and registrationId', async () => {
    await expect(recordSessionAttendanceEvidence({ ...BASE, eventId: '' }, NOW)).rejects.toMatchObject({
      message: 'eventId, sessionId, and registrationId are required',
    });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence rejects occurredAt older than the offline window', async () => {
    const old = new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000);
    await expect(
      recordSessionAttendanceEvidence({ ...BASE, occurredAt: old }, NOW)
    ).rejects.toMatchObject({ code: 'invalid_input' });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence rejects a clientEventId that is too long', async () => {
    await expect(
      recordSessionAttendanceEvidence(
        { ...BASE, clientEventId: 'x'.repeat(MAX_CLIENT_EVENT_ID_LENGTH + 1) },
        NOW
      )
    ).rejects.toMatchObject({ message: 'clientEventId is too long' });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence returns idempotent_replay without writing', async () => {
    const existing = { id: 'ev-existing', eventId: 'event-1' };
    mocks.evidenceFindUnique.mockResolvedValue(existing);
    const result = await recordSessionAttendanceEvidence({ ...BASE, clientEventId: 'scan-1' }, NOW);
    expect(result).toEqual({ status: 'idempotent_replay', evidence: existing });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence rejects registration not found for this event', async () => {
    await expect(
      recordSessionAttendanceEvidence({ ...BASE, registrationId: 'reg-foreign' }, NOW)
    ).rejects.toMatchObject({
      message: 'Registration not found for this event',
      code: 'not_found',
    });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence rejects session not found for this event', async () => {
    await expect(
      recordSessionAttendanceEvidence({ ...BASE, sessionId: 'sess-foreign' }, NOW)
    ).rejects.toMatchObject({
      message: 'Session not found for this event',
      code: 'not_found',
    });
    expect(mocks.evidenceCreate).not.toHaveBeenCalled();
  });

  it('recordSessionAttendanceEvidence creates an evidence row and returns it', async () => {
    const result = await recordSessionAttendanceEvidence(
      { ...BASE, clientEventId: 'scan-1', deviceId: 'gun-1' },
      NOW
    );
    expect(result.status).toBe('created');
    expect(result.evidence).toMatchObject({
      id: 'ev-1',
      eventId: 'event-1',
      sessionId: 'sess-1',
      registrationId: 'reg-1',
      kind: 'ENTRY_SCAN',
      source: 'scanner',
      clientEventId: 'scan-1',
      deviceId: 'gun-1',
      confidence: 'HIGH',
    });
    expect(rows).toEqual([expect.objectContaining({ id: 'ev-1' })]);
  });

  it('recordSessionAttendanceEvidence treats a P2002 race as idempotent replay', async () => {
    const existing = { id: 'ev-race', eventId: 'event-1' };
    mocks.evidenceCreate.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: 'test',
      })
    );
    mocks.evidenceFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
    const result = await recordSessionAttendanceEvidence({ ...BASE, clientEventId: 'scan-1' }, NOW);
    expect(result).toEqual({ status: 'idempotent_replay', evidence: existing });
  });
});
